import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Agent } from "@mastra/core/agent";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { ModelsModule } from "../../src/nest/models/models.module.js";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { resolveMastraModel } from "../../src/mastra/models/model-resolver.js";
import { ModelConnectionStore } from "../../src/services/model-connection-store.js";
import { startModelProvider } from "../fixtures/model-provider.js";

it("HTTP 提供完整公开目录；账户地址与 Gateway 限制在保存前校验，编辑不迁移旧引用", async () => {
  const root = mkdtempSync(join(tmpdir(), "orbit-provider-directory-"));
  const catalog = new ModelCatalog({ env: {}, connections: new ModelConnectionStore(root) });
  const app = await NestFactory.create({ module: ModelsModule, providers: [{ provide: ModelCatalog, useValue: catalog }] }, { logger: false, abortOnError: false });
  try {
    await app.listen(0, "127.0.0.1");
    const base = `${await app.getUrl()}/model-connections`;
    const directory = await fetch(`${base}/providers`);
    expect(directory.status).toBe(200);
    expect((await directory.json()).providers).toEqual(JSON.parse(JSON.stringify(catalog.listProviders())));
    const input = { name: "旧兼容连接", provider: "openai-compatible", modelId: "model", baseUrl: "https://example.com/v1", apiKey: "fixture-secret" };
    const post = (body: unknown) => fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    for (const provider of ["netlify", "cloudflare-workers-ai"]) {
      const invalid = await post({ ...input, provider, baseUrl: undefined });
      expect(invalid.status).toBe(400);
      expect(await invalid.text()).not.toContain("fixture-secret");
    }
    const cloudflare = await post({ ...input, provider: "cloudflare-workers-ai", baseUrl: "https://api.cloudflare.com/client/v4/accounts/test-account/ai/v1" });
    expect(cloudflare.status).toBe(201);
    const { connection } = await (await post(input)).json();
    const edit = await fetch(`${base}/${connection.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...input, provider: "deepseek", baseUrl: undefined, apiKey: undefined, reference: connection.reference }) });
    expect(edit.status).toBe(200);
    const { connection: revised } = await edit.json();
    expect(catalog.resolve(connection.reference)).toMatchObject({ providerId: "openai-compatible", baseUrl: input.baseUrl });
    expect(catalog.resolve(revised.reference)).toMatchObject({ providerId: "deepseek", apiKey: input.apiKey, config: { url: "https://api.deepseek.com" } });
    expect(await (await fetch(base)).text()).not.toContain("fixture-secret");
    const reloaded = new ModelCatalog({ env: {}, connections: new ModelConnectionStore(root) });
    expect(reloaded.resolve(revised.reference).providerId).toBe("deepseek");
    expect(reloaded.resolve(connection.reference).providerId).toBe("openai-compatible");
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ["openai", "/responses"],
  ["anthropic", "/messages"],
  ["google", "/models/test-model:generateContent"],
  ["deepseek", "/chat/completions"],
  ["kimi-for-coding", "/messages"],
  ["openai-compatible", "/chat/completions"],
])("保存的 %s 连接交给真实 Mastra SDK，使用正确请求路径 %s", async (id, path) => {
  const root = mkdtempSync(join(tmpdir(), "orbit-provider-sdk-"));
  const endpoint = await startModelProvider({ textOnly: true });
  try {
    const catalog = new ModelCatalog({ env: {}, connections: new ModelConnectionStore(root) });
    const connection = catalog.createConnection({ name: id, provider: id, modelId: "test-model", baseUrl: endpoint.baseUrl, apiKey: "fixture-key" });
    const { model } = await resolveMastraModel(connection.reference, catalog);
    const agent = new Agent({ id: `test-${id}`, name: "Test", instructions: "Only return text", model });
    const result = await agent.generate("Hello");
    expect(result.text).toContain("adapter-ok");
    expect(endpoint.requests).toHaveLength(1);
    expect(endpoint.requests[0]?.path).toContain(path);
  } finally {
    await endpoint.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
