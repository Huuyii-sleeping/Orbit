import { createServer, request } from "node:http";
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { createModelEgressProxy } from "../../../src/services/model-egress-proxy.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function fixture(status = 200, content = "provider reply") {
  let hits = 0;
  const provider = createServer((_req, res) => { hits++; res.writeHead(status, { "Content-Type": "application/json", Location: "https://127.0.0.1/metadata" }); res.end(content); });
  provider.listen(0, "127.0.0.1"); await once(provider, "listening");
  const address = provider.address(); if (!address || typeof address === "string") throw new Error();
  const local = `http://127.0.0.1:${address.port}`;
  cleanup.push(() => new Promise<void>((resolve) => { provider.closeAllConnections(); provider.close(() => resolve()); }));
  const proxy = await createModelEgressProxy({ baseURL: "https://public-model.example/v1", provider: "openai-compatible", apiKey: "private-provider-key", signal: new AbortController().signal,
    transport: { request: (url, options) => request(new URL(url.pathname, local), options), close: () => {} } });
  cleanup.push(proxy.close);
  return { proxy, hits: () => hits };
}
describe("模型按次出口代理", () => {
  it("非能力路径和额外请求不能使用代理；不跟随供应商重定向或泄漏错误正文", async () => {
    const { proxy, hits } = await fixture(302, "private-provider-key");
    const invalid = new URL(proxy.baseURL); invalid.pathname = "/arbitrary";
    expect((await fetch(invalid, { method: "POST", body: "{}" })).status).toBe(502); expect(hits()).toBe(0);
    const reply = await fetch(`${proxy.baseURL}/chat/completions`, { method: "POST", body: "{}" });
    expect(reply.status).toBe(502); expect(await reply.text()).not.toContain("private-provider-key"); expect(hits()).toBe(1);
    expect((await fetch(`${proxy.baseURL}/chat/completions`, { method: "POST", body: "{}" })).status).toBe(502); expect(hits()).toBe(1);
  });
  it("成功但畸形的响应进入 SDK 前也脱敏，超大响应终止并记录固定错误", async () => {
    const { proxy } = await fixture(200, "malformed private-provider-key response");
    expect(await (await fetch(`${proxy.baseURL}/chat/completions`, { method: "POST", body: "{}" })).text()).toBe("malformed [REDACTED] response");
    const large = await fixture(200, "x".repeat(1_048_577));
    try { await (await fetch(`${large.proxy.baseURL}/chat/completions`, { method: "POST", body: "{}" })).text(); } catch { /* server deliberately closes the oversized stream */ }
    expect(large.proxy.failure()).toMatchObject({ code: "MODEL_RESPONSE_LIMIT" });
  });
});
