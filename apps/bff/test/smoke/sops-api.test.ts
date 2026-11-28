import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinNodeRegistry, type AgentVersion, type WorkflowDraft } from "@orbit/workflow-core";
import { afterEach, describe, expect, it } from "vitest";
import { createBffHttpServer } from "../../src/server.js";
import { createTestDraft } from "../unit/sops/test-fixtures.js";

const servers: Server[] = [];
const roots: string[] = [];

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind");
  return `http://127.0.0.1:${address.port}`;
}

async function startBff(): Promise<string> {
  const dataRoot = await mkdtemp(join(tmpdir(), "orbit-sops-api-"));
  roots.push(dataRoot);
  const registryPath = join(dataRoot, "registry.json");
  await writeFile(registryPath, JSON.stringify({ skills: [] }), "utf8");
  await mkdir(join(dataRoot, "skills"), { recursive: true });
  const agent = createServer((_req, res) => {
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true }));
  });
  const agentBaseUrl = await listen(agent);
  return listen(await createBffHttpServer({
    agentBaseUrl,
    filePath: join(dataRoot, "business.json"),
    skillDataRoot: join(dataRoot, "skill-data"),
    skillsRoot: join(dataRoot, "skills"),
    remoteRegistryUrl: registryPath,
    registryServiceUrl: "",
    sopDataRoot: join(dataRoot, "sops"),
  }));
}

async function request(baseUrl: string, path: string, init?: RequestInit) {
  const response = await fetch(`${baseUrl}${path}`, init);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("SOP API smoke", () => {
  it("列表批量校验解析已发布 Agent，返回当前 revision 并阻断失效引用", async () => {
    const baseUrl = await startBff();
    const profile = await request(baseUrl, "/api/agents", json("POST", {
      name: "校验 Agent", systemPrompt: "只返回输入文本。", skills: [], skillIds: [],
    }));
    expect(profile.status).toBe(201);
    const agentId = (profile.body.agent as { id: string }).id;
    const published = await request(baseUrl, `/api/agents/${agentId}/versions`, json("POST", {}));
    expect(published.status).toBe(201);
    const version = published.body.version as AgentVersion;
    const definition = builtinNodeRegistry.get("agent")!;
    const config = { ...definition.createDefaultConfig(), agentProfileId: agentId, agentVersionId: version.id, outputSchema: version.outputSchema };
    const source = createTestDraft("api-valid-agent");
    const draft: WorkflowDraft = {
      ...source,
      nodes: [source.nodes[0]!, {
        kind: "builtin", id: "agent", type: "agent", version: definition.version,
        label: "Agent", position: { x: 0, y: 80 }, config, ports: definition.createPorts(config),
      }, source.nodes[1]!],
      edges: [
        { id: "start-agent", source: { nodeId: "start", portId: "out" }, target: { nodeId: "agent", portId: "in" } },
        { id: "agent-end", source: { nodeId: "agent", portId: "result" }, target: { nodeId: "end", portId: "in" } },
      ],
    };
    expect((await request(baseUrl, "/api/sops", json("POST", { draft }))).status).toBe(201);
    const valid = await request(baseUrl, "/api/sops/validations");
    expect(valid.status).toBe(200);
    expect(valid.body.data).toEqual([{ workflowId: draft.id, revision: 0, result: expect.objectContaining({ ok: true }) }]);
    expect((await request(baseUrl, `/api/sops/${draft.id}/publish`, json("POST", { expectedRevision: 0 }))).status).toBe(201);

    const invalid = { ...draft, nodes: draft.nodes.map((node) => node.type === "agent" ? { ...node, config: { ...config, agentVersionId: "missing" } } : node) };
    expect((await request(baseUrl, `/api/sops/${draft.id}`, json("PUT", { expectedRevision: 0, draft: invalid }))).status).toBe(200);
    const changed = await request(baseUrl, "/api/sops/validations");
    expect(changed.status).toBe(200);
    expect(changed.body.data).toEqual([{ workflowId: draft.id, revision: 1, result: expect.objectContaining({
      ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "agent.version-missing" })]),
    }) }]);
    expect((await request(baseUrl, `/api/sops/${draft.id}/publish`, json("POST", { expectedRevision: 1 }))).status).toBe(400);
  });

  it("默认发布 collect 并行，列表和导入预检一致阻断 fail-fast", async () => {
    const baseUrl = await startBff();
    const draft = createTestDraft("api-collect-parallel");
    const parallel = builtinNodeRegistry.get("parallel")!;
    const merge = builtinNodeRegistry.get("merge")!;
    const template = builtinNodeRegistry.get("template")!;
    const config = parallel.createDefaultConfig();
    const mergeConfig = { ...merge.createDefaultConfig(), parallelNodeId: "parallel" };
    const branches = ["a", "b"].map((id) => {
      const config = { template: id, variables: {} };
      return { kind: "builtin" as const, id, type: "template" as const, label: id, version: 1, position: { x: 0, y: 0 }, config, ports: template.createPorts(config) };
    });
    draft.nodes.splice(1, 0,
      { kind: "builtin", id: "parallel", type: "parallel", label: "并行", version: 1, position: { x: 0, y: 0 }, config, ports: parallel.createPorts(config) },
      ...branches,
      { kind: "builtin", id: "merge", type: "merge", label: "汇总", version: 1, position: { x: 0, y: 0 }, config: mergeConfig, ports: merge.createPorts(mergeConfig) },
    );
    draft.edges = [
      { id: "s-p", source: { nodeId: "start", portId: "out" }, target: { nodeId: "parallel", portId: "in" } },
      ...branches.flatMap((node, index) => [
        { id: `p-${node.id}`, source: { nodeId: "parallel", portId: config.branches[index]!.id }, target: { nodeId: node.id, portId: "in" } },
        { id: `${node.id}-m`, source: { nodeId: node.id, portId: "text" }, target: { nodeId: "merge", portId: "branches" } },
      ]),
      { id: "m-e", source: { nodeId: "merge", portId: "result" }, target: { nodeId: "end", portId: "in" } },
    ];
    expect((await request(baseUrl, "/api/sops", json("POST", { draft }))).status).toBe(201);
    expect((await request(baseUrl, `/api/sops/${draft.id}/publish`, json("POST", { expectedRevision: 0 }))).status).toBe(201);
    config.failurePolicy = "fail-fast";
    expect((await request(baseUrl, `/api/sops/${draft.id}`, json("PUT", { expectedRevision: 0, draft }))).status).toBe(200);
    const preview = await request(baseUrl, "/api/sops/import/preview", json("POST", { draft }));
    expect(preview.body.data).toMatchObject({ publishable: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "runtime.capability-disabled", message: expect.stringContaining("parallelFailFast") })]) });
    expect((await request(baseUrl, `/api/sops/${draft.id}/publish`, json("POST", { expectedRevision: 1 }))).status).toBe(400);
  });

  it("完成草稿、并发、发布、diff、模板和备份生命周期", async () => {
    const baseUrl = await startBff();
    const draft = createTestDraft("api-workflow");

    const created = await request(baseUrl, "/api/sops", json("POST", { draft }));
    expect(created.status).toBe(201);

    const legacyPreview = await request(baseUrl, "/api/sops/import/preview", json("POST", {
      draft: {
        id: "legacy-api-workflow",
        name: "旧版 API 流程",
        summary: "v1 import",
        updatedAt: Date.now(),
        nodes: [
          { id: "legacy-start", type: "start", label: "开始", position: { x: 0, y: 0 } },
          { id: "legacy-end", type: "end", label: "结束", position: { x: 0, y: 160 } },
        ],
        edges: [{ id: "legacy-edge", source: "legacy-start", target: "legacy-end" }],
      },
    }));
    expect(legacyPreview.status).toBe(200);
    expect(legacyPreview.body.data).toMatchObject({ migrated: true, draft: { schemaVersion: 2 } });

    const imported = await request(baseUrl, "/api/sops/import", json("POST", {
      draft: (legacyPreview.body.data as { draft: unknown }).draft,
    }));
    expect(imported.status).toBe(201);
    const importedId = (imported.body.data as { id: string }).id;
    const exported = await request(baseUrl, `/api/sops/${importedId}/export`);
    expect(exported.status).toBe(200);
    expect(exported.body.data).toMatchObject({ id: importedId, schemaVersion: 2 });

    const saved = await request(baseUrl, `/api/sops/${draft.id}/autosave`, json("POST", {
      expectedRevision: 0,
      draft: { ...draft, name: "自动保存版本" },
    }));
    expect(saved.status).toBe(200);
    expect((saved.body.data as { revision: number }).revision).toBe(1);

    const conflict = await request(baseUrl, `/api/sops/${draft.id}`, json("PUT", { expectedRevision: 0, draft }));
    expect(conflict.status).toBe(409);
    expect((conflict.body.error as { code: string }).code).toBe("SOP_REVISION_CONFLICT");

    const publish1 = await request(baseUrl, `/api/sops/${draft.id}/publish`, json("POST", { expectedRevision: 1, releaseNotes: "v1" }));
    expect(publish1.status).toBe(201);
    const version1 = publish1.body.data as { id: string };

    const saved2 = await request(baseUrl, `/api/sops/${draft.id}`, json("PUT", {
      expectedRevision: 1,
      draft: { ...(saved.body.data as object), name: "第二版" },
    }));
    expect(saved2.status).toBe(200);
    const publish2 = await request(baseUrl, `/api/sops/${draft.id}/publish`, json("POST", { expectedRevision: 2, releaseNotes: "v2" }));
    const version2 = publish2.body.data as { id: string };

    const diff = await request(baseUrl, `/api/sops/${draft.id}/versions/${version1.id}/diff?to=${encodeURIComponent(version2.id)}`);
    expect(diff.status).toBe(200);
    expect((diff.body.data as { fields: { nameChanged: boolean } }).fields.nameChanged).toBe(true);

    const restored = await request(baseUrl, `/api/sops/${draft.id}/versions/${version1.id}/drafts`, { method: "POST" });
    expect(restored.status).toBe(201);
    expect((restored.body.data as { id: string }).id).not.toBe(draft.id);

    const template = await request(baseUrl, "/api/sop-templates", json("POST", {
      name: "API 模板",
      sourceVersionId: version1.id,
      parameterSchema: { type: "object" },
    }));
    expect(template.status).toBe(201);
    const templateData = template.body.data as { id: string };
    const fromTemplate = await request(baseUrl, `/api/sop-templates/${templateData.id}/drafts`, json("POST", { parameters: { owner: "Orbit" } }));
    expect(fromTemplate.status).toBe(201);

    const backup = await request(baseUrl, "/api/sops/storage/backup", json("POST", { label: "smoke" }));
    expect(backup.status).toBe(201);
    expect((backup.body.data as { fileName: string }).fileName).toMatch(/smoke\.sqlite$/);
  });
});
