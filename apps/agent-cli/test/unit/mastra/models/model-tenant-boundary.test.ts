import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runWithServiceTenant } from "@orbit/service-auth";
import { ModelCatalog } from "../../../../src/mastra/models/model-catalog.js";
import { ModelConnectionStore } from "../../../../src/services/model-connection-store.js";
import { resolveMastraModel } from "../../../../src/mastra/models/model-resolver.js";

const roots: string[] = [];
const tenant = { issuer: "https://id.example", tenantId: "alpha", subject: "alice" };
const denied = { code: "MODEL_CONNECTION_SCOPE_REQUIRED", statusCode: 403 };
const input = { name: "本机配置", provider: "openai-compatible", modelId: "local-model", baseUrl: "http://127.0.0.1:9999/v1", apiKey: "private-local-secret" };
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "orbit-model-tenant-")); roots.push(root);
  const store = new ModelConnectionStore(root);
  const catalog = new ModelCatalog({ env: { MODEL_ID: "operator-model", OPENAI_API_KEY: "operator-env-secret", ANTHROPIC_API_KEY: "operator-anthropic-secret" },
    config: { models: { writer: { provider: "default", modelId: "operator-model" } } }, connections: store });
  const saved = catalog.createConnection(input);
  return { root, store, catalog, saved };
}

describe("本机模型目录与 SaaS 身份边界", () => {
  it("租户解析不能借用本机连接、全局别名、原生供应商或环境变量凭据", async () => {
    const { catalog, saved } = fixture();
    await runWithServiceTenant(tenant, async () => {
      for (const reference of [saved.reference, "writer", "bare-model", "anthropic/test", "unset-model", ""]) {
        expect(() => catalog.resolve(reference)).toThrowError(expect.objectContaining(denied));
        await expect(resolveMastraModel(reference, catalog)).rejects.toMatchObject(denied);
      }
    });
    expect(catalog.resolve(saved.reference)).toMatchObject({ apiKey: input.apiKey });
    expect(catalog.resolve("writer")).toMatchObject({ apiKey: "operator-env-secret" });
  });

  it("租户不能列举、创建、编辑、删除或恢复本机配置，拒绝前不访问或改写存储", () => {
    const { root, catalog, saved } = fixture();
    const before = readFileSync(join(root, "connections.json"), "utf8");
    // 损坏底层文件，确保边界检查先于读取、解析和解密。
    writeFileSync(join(root, "connections.json"), "broken-private-store");
    runWithServiceTenant(tenant, () => {
      for (const operation of [
        () => catalog.listConnections(), () => catalog.createConnection(input),
        () => catalog.updateConnection(saved.id, { ...input, reference: saved.reference }),
        () => catalog.deleteConnection(saved.id, { reference: saved.reference }),
        () => catalog.restoreConnection(saved.id, { reference: saved.reference }),
      ]) expect(operation).toThrowError(expect.objectContaining(denied));
    });
    expect(readFileSync(join(root, "connections.json"), "utf8")).toBe("broken-private-store");
    writeFileSync(join(root, "connections.json"), before);
    expect(catalog.listConnections().connections).toEqual([saved]);
    expect(readdirSync(root).sort()).toEqual(["connections.json", "key"]);
  });

  it("在租户上下文创建目录服务时立即拒绝，不加载全局配置文件", () => {
    expect(() => runWithServiceTenant(tenant, () => new ModelCatalog({ env: { MODEL_CONFIG_FILE: "/missing/private-model-file" } })))
      .toThrowError(expect.objectContaining(denied));
  });

  it("并行异步调用保持租户拒绝与本地使用互不污染", async () => {
    const { catalog, saved } = fixture();
    await Promise.all([
      runWithServiceTenant(tenant, async () => { await Promise.resolve(); expect(() => catalog.resolve(saved.reference)).toThrowError(expect.objectContaining(denied)); }),
      runWithServiceTenant({ ...tenant, issuer: "https://other.example", tenantId: "beta" }, async () => { await Promise.resolve(); expect(() => catalog.listConnections()).toThrowError(expect.objectContaining(denied)); }),
      (async () => { await Promise.resolve(); expect(catalog.resolve(saved.reference).apiKey).toBe(input.apiKey); })(),
    ]);
  });
});
