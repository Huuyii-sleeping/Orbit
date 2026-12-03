import { mkdtemp, readFile, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { Server } from "node:http";
import { afterEach, describe, it, expect, vi } from "vitest";
import { builtinNodeRegistry } from "@orbit/workflow-core";
import { organizationModelSecretPrefix } from "@orbit/service-auth/openbao";
import { createBffHttpServer } from "../../src/server.js";
import { createKeycloakFixture } from "../helpers/keycloak-fixture.js";
import { cleanupFixture, listenHttp, stopAgent } from "../helpers/workflow-http-fixture.js";
import { createTestDraft } from "../unit/sops/test-fixtures.js";
import { createTestHttpsProxy } from "../../../../scripts/test-https-proxy.mjs";
import { startModelProvider } from "../../../agent-cli/test/fixtures/model-provider.js";
import { ORGANIZATION_WORKFLOW_APPROVAL_POLICY } from "../../src/identity/workflow-approval-policy.js";
import { organizationSkillFixture, verifyOrganizationSkills } from "../helpers/organization-skills-live.js";
import { SopDatabase } from "../../src/storage/sop-database.js";
import { PlatformSkillsService } from "../../src/skills/platform-skills.service.js";
import { createStaticWebFixture } from "../helpers/static-web-fixture.mjs";
import { verifySkillManagementBrowser } from "../helpers/skills-browser-live.mjs";
import { verifyOrganizationChat } from "../helpers/organization-chat-live.js";
import Database from "better-sqlite3";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { try { await cleanupFixture(cleanup); } finally { vi.unstubAllEnvs(); } });
describe.skipIf(process.env.ORBIT_MODEL_SMOKE !== "1")("M2 真实身份、凭据与模型执行链路", () => {
  it("OIDC → 组织连接 → BFF → 独立 Agent → OpenBao → Mastra；隔离、失效、额度、取消与重启", async () => {
    const root = await mkdtemp(join(tmpdir(), "orbit-m2-full-")); cleanup.push(() => rm(root, { recursive: true, force: true }));
    const tls = JSON.parse(await readFile(process.env.ORBIT_KEYCLOAK_FIXTURE_PATH!, "utf8")) as { keyPath: string; certPath: string };
    const bao = JSON.parse(await readFile(process.env.ORBIT_OPENBAO_FIXTURE_PATH!, "utf8")) as { baseURL: string; token: string };
    let backend: string | undefined;
    let webURL: string | undefined;
    if (process.env.ORBIT_SKILL_BROWSER_SMOKE === "1") {
      const web = createStaticWebFixture(); webURL = await listenHttp(web);
      cleanup.push(() => new Promise<void>(resolve => { web.closeAllConnections(); web.close(() => resolve()); }));
    }
    const proxy: Server = await createTestHttpsProxy(tls.keyPath, tls.certPath, (path: string) => webURL && !/^\/(api|auth|internal)(\/|\?|$)/.test(path) ? webURL : backend);
    cleanup.push(() => new Promise<void>((resolve) => { proxy.closeAllConnections(); proxy.close(() => resolve()); }));
    const baseURL = (await listenHttp(proxy)).replace("http:", "https:");
    const identity = await createKeycloakFixture(process.env.ORBIT_KEYCLOAK_FIXTURE_PATH!, baseURL); cleanup.push(identity.close);
    await identity.setRoles("alice", ["admin"]);
    const mount = `m2-${randomUUID()}`;
    const admin = async (path: string, body: unknown) => {
      const response = await fetch(`${bao.baseURL}/v1/${path}`, { method: "POST", headers: { "X-Vault-Token": bao.token, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(5_000) });
      expect(response.ok, `OpenBao fixture ${response.status}`).toBe(true); return response;
    };
    await admin(`sys/mounts/${mount}`, { type: "kv", options: { version: "2" } });
    const keys = { alpha: "m2-alpha-private-key", beta: "m2-beta-private-key" };
    const paths = Object.fromEntries(Object.entries(identity.orgs).map(([org, tenantId]) => [org, `${organizationModelSecretPrefix({ issuer: identity.issuer, tenantId })}/primary`]));
    for (const org of ["alpha", "beta"] as const) await admin(`${mount}/data/${paths[org]}`, { options: { cas: 0 }, data: { apiKey: keys[org] } });
    const issue = async (kind: "metadata" | "data") => {
      const policy = `${kind}-${randomUUID()}`;
      await admin(`sys/policies/acl/${policy}`, { policy: Object.values(paths).map((path) => `path "${mount}/${kind}/${path}" { capabilities = ["read"] }`).join("\n") });
      const response = await admin("auth/token/create", { policies: [policy], no_default_policy: true, ttl: "10m", renewable: false });
      return (await response.json() as { auth: { client_token: string } }).auth.client_token;
    };
    const bffToken = await issue("metadata"); const executorToken = await issue("data");
    const tokenFile = join(root, "bff-token"); const executorFile = join(root, "executor-token");
    await writeFile(tokenFile, bffToken, { mode: 0o600 }); await writeFile(executorFile, executorToken, { mode: 0o600 });
    vi.stubEnv("OPENBAO_ADDR", bao.baseURL); vi.stubEnv("OPENBAO_MODEL_MOUNT", mount); vi.stubEnv("OPENBAO_TOKEN_FILE", tokenFile);
    const upstream = await startModelProvider({ textOnly: true }); cleanup.push(upstream.close);
    const providerTLS: Server = await createTestHttpsProxy(tls.keyPath, tls.certPath, () => upstream.baseUrl);
    cleanup.push(() => new Promise<void>((resolve) => { providerTLS.closeAllConnections(); providerTLS.close(() => resolve()); }));
    const providerURL = (await listenHttp(providerTLS)).replace("http:", "https:");
    const serviceToken = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
    const startAgent = async (port = 0) => {
      const entry = new URL("../../../agent-cli/test/fixtures/saas-model-server.ts", import.meta.url).href;
      const child = spawn(process.execPath, ["--import", createRequire(import.meta.url).resolve("tsx"), "--input-type=module", "--eval",
        `import { runSaasModelFixture } from ${JSON.stringify(entry)}; const server = await runSaasModelFixture(${port}); console.log('READY:' + server.address().port);`], {
        cwd: root, env: { ...process.env, AGENT_SERVICE_TOKEN: serviceToken, AGENT_MODE: "saas", MODEL_CONTROL_BASE_URL: baseURL,
          AGENT_SAAS_CHAT_ACCESS: process.env.ORBIT_CHAT_SMOKE === "1" ? "restricted" : "disabled",
          OPENBAO_EXECUTOR_TOKEN_FILE: executorFile, ORBIT_FIXTURE_MODEL_ORIGIN: providerURL,
          TSX_TSCONFIG_PATH: fileURLToPath(new URL("../../../agent-cli/tsconfig.json", import.meta.url)) }, stdio: ["ignore", "pipe", "pipe"],
      });
      let output = ""; child.stderr!.on("data", (chunk) => { output += String(chunk); });
      const url = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("M2 Agent startup timeout")), 30_000);
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
        child.once("exit", () => { clearTimeout(timer); reject(new Error("M2 Agent exited before ready")); });
        child.stdout!.on("data", (chunk) => { output += String(chunk); const ready = /READY:(\d+)/.exec(output); if (ready) { clearTimeout(timer); resolve(`http://127.0.0.1:${ready[1]}`); } });
      }).catch(async (error) => { await stopAgent(child); throw error; });
      return { child, baseURL: url, output: () => output };
    };
    let agent = await startAgent(); cleanup.push(() => stopAgent(agent.child));
    let publicReference = "";
    if (process.env.ORBIT_SKILL_SMOKE === "1") {
      const platform = new SopDatabase({ sopDataRoot: join(root, "sops") });
      try { publicReference = new PlatformSkillsService(platform).importPackage(organizationSkillFixture("1.0.0", "M4_PUBLIC_REFERENCE_GUIDE")).reference; }
      finally { platform.onModuleDestroy(); }
    }
    const bff = await createBffHttpServer({ agentBaseUrl: agent.baseURL, agentServiceToken: serviceToken, filePath: join(root, "business.json"), sopDataRoot: join(root, "sops"), skillDataRoot: join(root, "skills"),
      identity: { mode: "saas", baseURL, issuerBaseURL: identity.issuer, jwksURL: `${identity.issuer}/protocol/openid-connect/certs`, clientID: identity.clientID, clientSecret: identity.clientSecret,
        sessionSecret: "d".repeat(64), sessionStorePath: join(root, "sessions.sqlite"), workflowAccess: "restricted", modelAccess: "restricted",
        skillAccess: process.env.ORBIT_SKILL_SMOKE === "1" ? "restricted" : "disabled",
        chatAccess: process.env.ORBIT_CHAT_SMOKE === "1" ? "restricted" : "disabled" } });
    cleanup.push(() => new Promise<void>((resolve, reject) => { bff.closeAllConnections(); bff.close((error) => error ? reject(error) : resolve()); }));
    backend = await listenHttp(bff);
    const alice = await identity.login(baseURL, "alice"); const bob = await identity.login(baseURL, "bob"); const mallory = await identity.login(baseURL, "mallory");
    const api = async (jar: typeof alice, path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
      const response = await fetch(`${baseURL}${path}`, { method, signal: AbortSignal.timeout(10_000), headers: { Cookie: jar.header(), ...(body === undefined ? {} : { Origin: baseURL, "Content-Type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const result = await response.json(); const serialized = JSON.stringify(result);
      for (const secret of [keys.alpha, keys.beta, bffToken, executorToken]) expect(serialized).not.toContain(secret);
      return { status: response.status, ...result };
    };
    const modelInput = { name: "组织模型", provider: "openai-compatible", modelId: "test-model", baseUrl: "https://models.example/v1", credential: { name: "primary", version: 1 } };
    const created = await api(alice, "/api/organization-model-connections", modelInput); expect(created.status).toBe(201);
    if (process.env.ORBIT_SKILL_BROWSER_SMOKE === "1" && process.env.ORBIT_SKILL_BROWSER_ONLY === "1") {
      await verifySkillManagementBrowser({ baseURL, identity, modelReference: created.data.reference, requests: upstream.requests });
      return;
    }
    expect((await api(bob, "/api/organization-model-connections")).status).toBe(403);
    expect((await api(mallory, `/api/organization-model-connections/${created.data.id}`)).status).toBe(404);
    expect((await api(mallory, "/api/organization-model-connections")).data.connections).toEqual([]);
    expect((await fetch(`${baseURL}/internal/models/invocations`, { method: "POST", headers: { Cookie: alice.header(), "Content-Type": "application/json" }, body: "{}" })).status).toBe(401);
    const workflow = createTestDraft("m2-llm"); const definition = builtinNodeRegistry.get("llm")!;
    const config = { ...definition.createDefaultConfig(), model: created.data.reference, prompt: { kind: "literal" as const, value: "Return JSON" } };
    workflow.nodes.splice(1, 0, { kind: "builtin", type: "llm", id: "llm", version: 1, label: "模型", position: { x: 0, y: 80 }, config, ports: definition.createPorts(config) });
    workflow.edges = [{ id: "a", source: { nodeId: "start", portId: "out" }, target: { nodeId: "llm", portId: "in" } }, { id: "b", source: { nodeId: "llm", portId: "text" }, target: { nodeId: "end", portId: "in" } }];
    expect((await api(alice, "/api/sops", { draft: workflow })).status).toBe(201);
    const published = await api(bob, `/api/sops/${workflow.id}/publish`, { expectedRevision: 0 }); expect(published.status).toBe(201);
    const run = async () => {
      const started = await api(alice, "/api/workflow-runs", { workflowId: workflow.id, versionId: published.data.id, mode: "production" });
      expect(started.status, JSON.stringify(started)).toBe(201); const id = started.data.id;
      let result: any;
      await expect.poll(async () => { result = await api(alice, `/api/workflow-runs/${id}`); return ["succeeded", "failed", "cancelled"].includes(result.data?.status); }, { timeout: 12_000 }).toBe(true);
      return { id, result: result.data };
    };
    const successful = await run(); expect(successful.result.status).toBe("succeeded");
    expect(successful.result.nodeRuns.llm.output.text).toBe('{"text":"adapter-ok"}');
    expect(upstream.requests[0]!.headers.authorization).toBe(`Bearer ${keys.alpha}`);
    expect((await api(mallory, `/api/workflow-runs/${successful.id}`)).status).toBe(404);
    expect((await api(alice, "/api/organization-model-connections/usage/today")).data).toMatchObject({ calls: 1, active: 0, known: 1, inputTokens: 8, outputTokens: 4 });
    await admin(`${mount}/data/${paths.alpha}`, { options: { cas: 1 }, data: { apiKey: "m2-rotated-key" } });
    const updated = await api(alice, `/api/organization-model-connections/${created.data.id}`, { ...modelInput, credential: { name: "primary", version: 2 }, expectedRevision: 1 }, "PATCH"); expect(updated.status).toBe(200);
    await run(); expect(upstream.requests.at(-1)!.headers.authorization).toBe(`Bearer ${keys.alpha}`); // 发布固定旧版本。
    expect((await api(alice, `/api/organization-model-connections/${created.data.id}`, { expectedRevision: 2 }, "DELETE")).status).toBe(200);
    expect((await api(alice, "/api/workflow-runs", { workflowId: workflow.id, versionId: published.data.id, mode: "production" })).status).toBe(409);
    await api(alice, `/api/organization-model-connections/${created.data.id}/restore`, { expectedRevision: 3 });
    await admin(`${mount}/delete/${paths.alpha}`, { versions: [1] });
    expect((await run()).result).toMatchObject({ status: "failed", error: { code: "MODEL_CREDENTIAL_UNAVAILABLE" } });
    await admin(`${mount}/undelete/${paths.alpha}`, { versions: [1] });
    upstream.state.statusCode = 429;
    expect((await run()).result).toMatchObject({ status: "failed", error: { code: "MODEL_UPSTREAM_ERROR" } }); upstream.state.statusCode = 200;
    upstream.state.hold = true;
    const started = await api(alice, "/api/workflow-runs", { workflowId: workflow.id, versionId: published.data.id, mode: "production" });
    await expect.poll(() => upstream.requests.length).toBe(4);
    expect((await api(alice, `/api/workflow-runs/${started.data.id}/cancel`, {})).status).toBe(202); upstream.state.hold = false;
    await expect.poll(async () => (await api(alice, "/api/organization-model-connections/usage/today")).data.active).toBe(0);
    const oldAgent = agent; const oldPort = Number(new URL(agent.baseURL).port); await stopAgent(oldAgent.child); agent = await startAgent(oldPort);
    expect((await run()).result.status).toBe("succeeded");
    for (const secret of [keys.alpha, keys.beta, bffToken, executorToken]) expect(oldAgent.output() + agent.output()).not.toContain(secret);
    expect((await api(alice, "/api/organization-model-connections/usage/today")).data).toMatchObject({ calls: 6, active: 0, known: 3, unknown: 3 });
    // 同一个执行进程并发服务两个组织，各自使用其 OpenBao 路径与 Key。
    const betaModel = await api(mallory, "/api/organization-model-connections", modelInput); expect(betaModel.status).toBe(201);
    const betaWorkflow = structuredClone(workflow); const betaNode = betaWorkflow.nodes.find((node) => node.id === "llm")!;
    if (betaNode.kind !== "builtin" || betaNode.type !== "llm") throw new Error("fixture LLM missing");
    betaNode.config.model = betaModel.data.reference;
    expect((await api(mallory, "/api/sops", { draft: betaWorkflow })).status).toBe(201);
    const betaVersion = await api(mallory, `/api/sops/${workflow.id}/publish`, { expectedRevision: 0 }); expect(betaVersion.status).toBe(201);
    const beforeParallel = upstream.requests.length;
    await Promise.all([run(), (async () => {
      const started = await api(mallory, "/api/workflow-runs", { workflowId: workflow.id, versionId: betaVersion.data.id, mode: "production" }); expect(started.status).toBe(201);
      await expect.poll(async () => (await api(mallory, `/api/workflow-runs/${started.data.id}`)).data.status).toBe("succeeded");
    })()]);
    expect(new Set(upstream.requests.slice(beforeParallel).map((request) => request.headers.authorization))).toEqual(new Set([`Bearer ${keys.alpha}`, `Bearer ${keys.beta}`]));
    expect((await api(mallory, "/api/organization-model-connections/usage/today")).data).toMatchObject({ calls: 1, known: 1, unknown: 0 });
    const replay = await fetch(`${baseURL}/api/workflow-runs/${successful.id}/events`, { headers: { Cookie: alice.header() }, signal: AbortSignal.timeout(5_000) });
    expect(replay.status).toBe(200); const replayText = await replay.text(); expect(replayText).toContain("adapter-ok"); expect(replayText).not.toContain(keys.alpha);
    // 已发布、已启动、已等待审批的运行也不能绕过后续停用；重启后仍须重新授权。
    const gated = structuredClone(workflow); gated.id = "m2-approval";
    const approval = builtinNodeRegistry.get("human-approval")!; const approvalConfig = { ...approval.createDefaultConfig(), policyId: ORGANIZATION_WORKFLOW_APPROVAL_POLICY };
    gated.nodes.splice(1, 0, { kind: "builtin", type: "human-approval", id: "approval", version: 1, label: "审批", position: { x: 0, y: 40 }, config: approvalConfig, ports: approval.createPorts(approvalConfig) });
    gated.edges = [{ id: "a", source: { nodeId: "start", portId: "out" }, target: { nodeId: "approval", portId: "in" } },
      { id: "b", source: { nodeId: "approval", portId: "approved" }, target: { nodeId: "llm", portId: "in" } },
      { id: "c", source: { nodeId: "llm", portId: "text" }, target: { nodeId: "end", portId: "in" } }];
    expect((await api(alice, "/api/sops", { draft: gated })).status).toBe(201);
    const gatedVersion = await api(bob, `/api/sops/${gated.id}/publish`, { expectedRevision: 0 }); expect(gatedVersion.status).toBe(201);
    const waiting = await api(alice, "/api/workflow-runs", { workflowId: gated.id, versionId: gatedVersion.data.id, mode: "production" }); expect(waiting.status).toBe(201);
    let interrupt = "";
    await expect.poll(async () => { const snapshot = (await api(alice, `/api/workflow-runs/${waiting.data.id}`)).data; interrupt = snapshot.waiting?.waiting?.interruptId; return snapshot.status; }).toBe("waiting");
    expect((await api(alice, `/api/organization-model-connections/${created.data.id}`, { expectedRevision: 4 }, "DELETE")).status).toBe(200);
    const beforeResume = upstream.requests.length;
    await stopAgent(agent.child); agent = await startAgent(oldPort);
    const resumed = await api(bob, `/api/workflow-runs/${waiting.data.id}/resume`, { interruptId: interrupt, action: "approve", idempotencyKey: "m2-disabled-model", data: {} });
    expect(resumed.status, JSON.stringify(resumed)).toBe(200);
    expect(resumed.data).toMatchObject({ status: "failed", error: { code: "MODEL_CONNECTION_DELETED" } });
    expect(upstream.requests).toHaveLength(beforeResume);
    expect((await api(alice, "/api/organization-model-connections/usage/today")).data).toMatchObject({ calls: 7, known: 4, unknown: 3 });
    if (process.env.ORBIT_CHAT_SMOKE === "1") {
      expect((await api(alice, `/api/organization-model-connections/${created.data.id}/restore`, { expectedRevision: 5 })).status).toBe(200);
      const skillReferences = process.env.ORBIT_SKILL_SMOKE === "1" ? await verifyOrganizationSkills({ alice, bob, mallory, api, publicReference, modelReference: created.data.reference, betaModelReference: betaModel.data.reference }) : undefined;
      await verifyOrganizationChat({
        skillReferences, expectedPublicSkillText: skillReferences ? "M4_PUBLIC_REFERENCE_GUIDE" : undefined, expectedSkillText: skillReferences ? "M4_PINNED_ORGANIZATION_GUIDE_V1" : undefined, forbiddenSkillText: "M4_NEW_VERSION_MUST_NOT_REPLACE_V1", baseURL, alice, bob, mallory, api, modelReference: created.data.reference, state: upstream.state, requests: upstream.requests,
        restart: async () => { await stopAgent(agent.child); agent = await startAgent(oldPort); },
        loginEditor: async () => { await identity.setRoles("bob", ["editor"]); return identity.login(baseURL, "bob"); },
        logoutEditor: () => identity.logout("bob"),
      });
      await expect.poll(async () => {
        const metadata = new Database(join(root, "sops", "workflows.sqlite"), { readonly: true });
        try { return metadata.prepare("select count(*) as n from organization_sessions where deleted_at is not null and memory_cleaned_at is null").get(); }
        finally { metadata.close(); }
      }, { timeout: 12_000 }).toEqual({ n: 0 });
      const memoryDatabase = new Database(join(root, ".runtime", "mastra", "v1", "mastra.db"), { readonly: true });
      try {
        expect(memoryDatabase.prepare("select count(*) as n from mastra_threads where resourceId like 'session-memory:%'").get()).toEqual({ n: 0 });
        expect(memoryDatabase.prepare("select count(*) as n from mastra_messages where resourceId like 'session-memory:%'").get()).toEqual({ n: 0 });
      } finally { memoryDatabase.close(); }
      const remaining = JSON.parse(await readFile(join(root, ".runtime", "organization-chat.json"), "utf8"));
      expect(remaining.sessions).toEqual({}); expect(Object.keys(remaining.purged)).toHaveLength(1);
    }
    if (process.env.ORBIT_SKILL_BROWSER_SMOKE === "1") await verifySkillManagementBrowser({ baseURL, identity, modelReference: updated.data.reference, requests: upstream.requests });
    for (const secret of [keys.alpha, keys.beta, bffToken, executorToken]) expect(agent.output()).not.toContain(secret);
    const inspect = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await inspect(path);
        else if (entry.isFile()) {
          const contents = await readFile(path);
          for (const key of [keys.alpha, keys.beta, "m2-rotated-key"]) expect(contents.includes(Buffer.from(key)), `API Key persisted in ${entry.name}`).toBe(false);
        }
      }
    };
    await inspect(root); // 包含产品 SQLite、WAL、Runtime journal/snapshot 和框架日志。
  }, process.env.ORBIT_SKILL_BROWSER_SMOKE === "1" ? 360_000 : process.env.ORBIT_CHAT_SMOKE === "1" ? 240_000 : 120_000);
});
