import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, it, expect } from "vitest";
import { NestFactory } from "@nestjs/core";
import { SopDatabase } from "../../src/storage/sop-database.js";
import { OrganizationModelConnectionsModule } from "../../src/models/organization-model-connections.module.js";
import { OpenBaoModelCredentials, organizationModelSecretPrefix } from "../../src/models/openbao-model-credentials.js";
import { runWithOrganizationAuthorization } from "../../src/identity/organization-authorization.js";
import { verifiedIdentityFromClaims } from "../../src/identity/organization-claims.js";
import { cleanupFixture } from "../helpers/workflow-http-fixture.js";
import { runWithServiceTenant } from "@orbit/service-auth";
import { OpenBaoModelClient } from "@orbit/service-auth/openbao";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(() => cleanupFixture(cleanup));
describe.skipIf(!process.env.ORBIT_OPENBAO_FIXTURE_PATH)("真实 OpenBao KV v2 → 组织连接控制面", () => {
  it("最小权限验证固定版本，隔离组织、审计、Token 轮换、凭据删除/销毁及持久化重启", async () => {
    const config = JSON.parse(await readFile(process.env.ORBIT_OPENBAO_FIXTURE_PATH!, "utf8")) as { baseURL: string; token: string };
    expect(new URL(config.baseURL).hostname).toBe("127.0.0.1");
    const root = await mkdtemp(join(tmpdir(), "orbit-openbao-live-")); cleanup.push(() => rm(root, { recursive: true, force: true }));
    const admin = async (path: string, body?: unknown, method = "POST") => {
      const response = await fetch(`${config.baseURL}/v1/${path}`, { method, signal: AbortSignal.timeout(5_000), headers: {
        "X-Vault-Token": config.token, "Content-Type": "application/json",
      }, body: body === undefined ? undefined : JSON.stringify(body) });
      expect(response.ok, `OpenBao test setup: ${path}: ${response.status}`).toBe(true);
      return response;
    };
    const mount = `orbit-${randomUUID()}`;
    await admin(`sys/mounts/${mount}`, { type: "kv", options: { version: "2" } });
    const scope = { issuer: "https://id.example", tenantId: "alpha" };
    const path = `${organizationModelSecretPrefix(scope)}/primary`;
    const secret = "DO_NOT_EXPOSE_LIVE_API_KEY";
    await admin(`${mount}/data/${path}`, { options: { cas: 0 }, data: { apiKey: secret } });
    const policy = `metadata-${randomUUID()}`;
    await admin(`sys/policies/acl/${policy}`, { policy: `path "${mount}/metadata/${organizationModelSecretPrefix(scope)}/*" { capabilities = ["read"] }` });
    const issue = async () => {
      const response = await admin("auth/token/create", { policies: [policy], no_default_policy: true, ttl: "5m", renewable: false });
      return (await response.json() as { auth: { client_token: string } }).auth.client_token;
    };
    const tokenFile = join(root, "bao-token");
    const firstToken = await issue(); await writeFile(tokenFile, firstToken, { mode: 0o600 });
    const dataRequest = await fetch(`${config.baseURL}/v1/${mount}/data/${path}?version=1`, { headers: { "X-Vault-Token": firstToken } });
    expect(dataRequest.status).toBe(403); // BFF Token 不能读取真实密钥。
    const credentials = new OpenBaoModelCredentials({ baseURL: config.baseURL, mount, tokenFile });
    const database = new SopDatabase({ sopDataRoot: root, requireTenantContext: true });
    const { Module } = await import("@nestjs/common");
    @Module({ providers: [{ provide: SopDatabase, useValue: database }], exports: [SopDatabase] })
    class TestDatabase {}
    const app = await NestFactory.create(OrganizationModelConnectionsModule.register({ module: TestDatabase }, credentials), { logger: false, abortOnError: false });
    cleanup.push(() => app.close());
    // 仅此测试宿主注入可信身份；生产仍由 OIDC 建立，模型白名单尚未开放。
    app.use((req: { headers: Record<string, string | undefined> }, _res: unknown, next: () => void) => {
      const tenantId = req.headers["test-tenant"] ?? "alpha";
      const role = req.headers["test-role"];
      const roles = role === "viewer" || role === "editor" ? [role] : ["admin"];
      const issuer = req.headers["test-issuer"] === "other" ? "https://other.example" : scope.issuer;
      runWithOrganizationAuthorization(verifiedIdentityFromClaims({ iss: issuer, sub: "test-user", organization: { org: { id: tenantId } }, orbit_org_roles: { [tenantId]: roles } }), next);
    });
    await app.listen(0, "127.0.0.1"); const baseURL = await app.getUrl();
    const request = async (suffix = "", body?: unknown, method = "GET", headers = {}) => {
      const response = await fetch(`${baseURL}/api/organization-model-connections${suffix}`, { method, headers: { "Content-Type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
      const json = await response.json() as { data: { id: string; reference: string; revision: number }; error?: { code: string } };
      expect(JSON.stringify(json)).not.toContain(secret); expect(JSON.stringify(json)).not.toContain(firstToken);
      return { status: response.status, ...json };
    };
    const input = { name: "真实凭据", provider: "openai-compatible", modelId: "model", baseUrl: "https://models.example/v1", credential: { name: "primary", version: 1 } };
    expect((await request("", input, "POST", { "test-role": "viewer" })).status).toBe(403);
    const created = await request("", input, "POST"); expect(created.status).toBe(201);
    expect(await request("", undefined, "GET", { "test-role": "editor" })).toMatchObject({ status: 200, data: { connections: [expect.objectContaining({ id: created.data.id })] } });
    expect((await request(`/${created.data.id}`, { ...input, expectedRevision: 1 }, "PATCH", { "test-role": "editor" })).status).toBe(403);
    expect((await request(`/${created.data.id}`, undefined, "GET", { "test-tenant": "beta" })).status).toBe(404);
    expect((await request(`/${created.data.id}`, undefined, "GET", { "test-issuer": "other" })).status).toBe(404);
    expect((await request("", { ...input, apiKey: secret }, "POST")).status).toBe(400);
    expect((await request("", { ...input, credential: { name: "../alpha", version: 1 } }, "POST")).status).toBe(400);
    expect((await request("?limit=101")).status).toBe(400);
    expect((await request("", input, "POST", { "test-tenant": "beta" })).status).toBe(503); // 不能借用 alpha 的密钥名称。
    await admin(`${mount}/data/${path}`, { options: { cas: 1 }, data: { apiKey: "rotated-private-key" } });
    const updated = await request(`/${created.data.id}`, { ...input, credential: { name: "primary", version: 2 }, expectedRevision: 1 }, "PATCH");
    expect(updated.status).toBe(200); expect(updated.data.revision).toBe(2);
    expect((await request(`/${created.data.id}`, { ...input, expectedRevision: 1 }, "PATCH")).status).toBe(409);
    expect(await request(`/${created.data.id}`, { expectedRevision: 2 }, "DELETE")).toMatchObject({ status: 200, data: { revision: 3 } });
    expect(await request()).toMatchObject({ status: 200, data: { connections: [] } });
    expect(await request("?deleted=true&limit=1")).toMatchObject({ status: 200, data: { connections: [expect.objectContaining({ id: created.data.id, deletedAt: expect.any(Number) })] } });
    expect((await request(`/${created.data.id}`, { ...input, expectedRevision: 3 }, "PATCH")).status).toBe(409);
    expect(await request(`/${created.data.id}/restore`, { expectedRevision: 3 }, "POST")).toMatchObject({ status: 200, data: { revision: 4 } });
    expect((await request(`/${created.data.id}/restore`, { expectedRevision: 3 }, "POST")).status).toBe(409);
    await admin("auth/token/revoke", { token: firstToken });
    expect((await request(`/${created.data.id}`, { ...input, expectedRevision: 4 }, "PATCH")).status).toBe(503);
    await writeFile(tokenFile, await issue());
    expect((await request(`/${created.data.id}`, { ...input, expectedRevision: 4 }, "PATCH")).status).toBe(200); // Token 文件轮换生效。
    await admin(`${mount}/delete/${path}`, { versions: [1] });
    expect((await request("", input, "POST")).status).toBe(503);
    await admin(`${mount}/undelete/${path}`, { versions: [1] });
    expect((await request("", input, "POST")).status).toBe(201);
    await admin(`${mount}/destroy/${path}`, { versions: [1] });
    expect((await request("", input, "POST")).status).toBe(503);
    const audit = JSON.stringify(database.database.prepare("select * from organization_audit_events").all());
    expect(audit).not.toContain(secret); expect(audit).not.toContain(firstToken); expect(audit).toContain("model.manage");
    const pathOnDisk = database.databasePath;
    await app.close();
    const reopened = new SopDatabase({ sopDatabasePath: pathOnDisk, requireTenantContext: true });
    try {
      expect(reopened.health().migrationVersion).toBe(11);
      expect(reopened.database.prepare("select count(*) as count from organization_model_connections").get()).toEqual({ count: 2 });
      expect(reopened.database.prepare("pragma foreign_key_check").all()).toEqual([]);
      expect(JSON.stringify(reopened.database.prepare("select config_json from organization_model_revisions").all())).not.toContain(secret);
    } finally { reopened.onModuleDestroy(); }
  }, 45_000);

  it("执行端独立 data ACL 读取固定版本，拒绝跨组织/issuer，撤销与版本失效不被缓存", async () => {
    const config = JSON.parse(await readFile(process.env.ORBIT_OPENBAO_FIXTURE_PATH!, "utf8")) as { baseURL: string; token: string };
    const root = await mkdtemp(join(tmpdir(), "orbit-openbao-executor-live-")); cleanup.push(() => rm(root, { recursive: true, force: true }));
    const admin = async (path: string, body: unknown) => {
      const result = await fetch(`${config.baseURL}/v1/${path}`, { method: "POST", headers: { "X-Vault-Token": config.token, "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(5_000) });
      expect(result.ok, `OpenBao executor fixture: ${result.status}`).toBe(true);
      return result;
    };
    const mount = `executor-${randomUUID()}`;
    await admin(`sys/mounts/${mount}`, { type: "kv", options: { version: "2" } });
    const tenant = { issuer: "https://id.example", tenantId: "alpha", subject: "alice" };
    const prefix = organizationModelSecretPrefix(tenant); const path = `${prefix}/primary`;
    await admin(`${mount}/data/${path}`, { options: { cas: 0 }, data: { apiKey: "fixed-first-key" } });
    await admin(`${mount}/data/${path}`, { options: { cas: 1 }, data: { apiKey: "fixed-second-key" } });
    const policy = `executor-${randomUUID()}`;
    await admin(`sys/policies/acl/${policy}`, { policy: `path "${mount}/data/${prefix}/*" { capabilities = ["read"] }` });
    const issue = async () => {
      const response = await admin("auth/token/create", { policies: [policy], no_default_policy: true, ttl: "5m", renewable: false });
      return (await response.json() as { auth: { client_token: string } }).auth.client_token;
    };
    const firstToken = await issue(); const tokenFile = join(root, "executor-token");
    await writeFile(tokenFile, firstToken, { mode: 0o600 });
    // 与 Agent reader 共用同一个服务器端适配；不从 BFF 导入 Agent Runtime。
    const executor = new OpenBaoModelClient({ baseURL: config.baseURL, mount, tokenFile });
    const credential = { name: "primary", version: 1 };
    const read = (version = 1) => runWithServiceTenant(tenant, () => executor.readApiKey({ ...credential, version }));
    await expect(read()).resolves.toBe("fixed-first-key");
    await expect(read(2)).resolves.toBe("fixed-second-key");
    await expect(runWithServiceTenant(tenant, () => executor.verify(credential))).rejects.toMatchObject({ code: "MODEL_CREDENTIAL_UNAVAILABLE" }); // 无 metadata 权限。
    for (const outsider of [{ ...tenant, tenantId: "beta" }, { ...tenant, issuer: "https://other.example" }]) {
      await expect(runWithServiceTenant(outsider, () => executor.readApiKey(credential))).rejects.toMatchObject({ code: "MODEL_CREDENTIAL_UNAVAILABLE" });
    }
    await admin("auth/token/revoke", { token: firstToken });
    await expect(read()).rejects.toMatchObject({ code: "MODEL_CREDENTIAL_UNAVAILABLE" });
    await writeFile(tokenFile, await issue());
    await expect(read()).resolves.toBe("fixed-first-key");
    await admin(`${mount}/delete/${path}`, { versions: [1] });
    await expect(read()).rejects.toMatchObject({ code: "MODEL_CREDENTIAL_UNAVAILABLE" });
    await expect(read(2)).resolves.toBe("fixed-second-key");
    await admin(`${mount}/undelete/${path}`, { versions: [1] });
    await expect(read()).resolves.toBe("fixed-first-key");
    await admin(`${mount}/destroy/${path}`, { versions: [1] });
    await expect(read()).rejects.toMatchObject({ code: "MODEL_CREDENTIAL_UNAVAILABLE" });
    await expect(read(2)).resolves.toBe("fixed-second-key");
  }, 30_000);
});
