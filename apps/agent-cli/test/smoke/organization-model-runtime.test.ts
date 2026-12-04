import { createServer, request } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { associateWorkflowRun, createWorkflowMetricsMiddleware, runWithServiceTenant, traceWorkflowRequests } from "@orbit/service-auth";
import type { WorkflowIRNode } from "@orbit/workflow-core";
import type { OrganizationModelConnectionRevision } from "@orbit/runtime-contracts";
import { OrganizationWorkflowModelResolver } from "../../src/mastra/models/organization-model-resolver.js";
import { createModelEgressProxy } from "../../src/services/model-egress-proxy.js";
import { startModelProvider } from "../fixtures/model-provider.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const tenant = { issuer: "https://id.example", tenantId: "alpha", subject: "alice" };
const reference = `org-connection:${randomUUID()}`;
const node: WorkflowIRNode = { kind: "executable", id: "llm", type: "llm", nodeVersion: 1, label: "模型", disabled: false,
  config: { model: reference, prompt: { kind: "literal", value: "hello" } }, ports: { inputs: [], outputs: [] }, executor: { id: "workflow.llm", version: 1 },
  execution: { timeoutMs: 60_000, maxAttempts: 1, retryBackoffMs: 0, idempotent: false, onError: "fail" } };
async function fixture(provider: OrganizationModelConnectionRevision["provider"] = "openai-compatible", timeoutMs?: number, omitUsage = false) {
  const upstream = await startModelProvider({ textOnly: true, omitUsage }); cleanup.push(upstream.close);
  const connection: OrganizationModelConnectionRevision = { id: randomUUID(), reference, revision: 1, createdAt: Date.now(), name: "模型", provider,
    modelId: "test-model", baseUrl: "https://models.example/v1", credential: { name: "primary", version: 1 } };
  const control = { begin: vi.fn(async () => ({ id: randomUUID(), expiresAt: Date.now() + 70_000, connection })), complete: vi.fn(async () => {}) };
  const keys = { read: vi.fn(async () => "organization-private-key") };
  const resolver = new OrganizationWorkflowModelResolver({ control, keys, timeoutMs,
    proxy: (input) => createModelEgressProxy({ ...input, transport: {
      request: (url, options) => request(new URL(`${url.pathname}${url.search}`, upstream.baseUrl), options), close: () => {},
    } }) });
  const deltas: string[] = [];
  const execute = (signal = new AbortController().signal, prompt = "Return JSON", runId = "run") => runWithServiceTenant(tenant, () => resolver.stream({
    workflowId: "workflow", runId, node, prompt, signal, requestContext: {}, onDelta: (delta) => deltas.push(delta),
  }));
  return { upstream, connection, control, keys, resolver, execute, deltas };
}

describe("组织模型：真实 Mastra/SDK → 按次出口代理 → 协议服务", () => {
  for (const provider of ["openai-compatible", "openai", "anthropic", "google", "deepseek"] as const) {
    it(`${provider} 复用 Mastra 协议，实际出口使用组织密钥且不会传输工具`, async () => {
      const { execute, control, keys, upstream, deltas } = await fixture(provider);
      const result = await execute();
      expect(result.text).toBe('{"text":"adapter-ok"}'); expect(deltas.join("")).toBe(result.text);
      expect(control.begin).toHaveBeenCalledWith({ reference, runId: "run", nodeId: "llm" }, expect.any(AbortSignal));
      expect(keys.read).toHaveBeenCalledWith({ name: "primary", version: 1 }, expect.any(AbortSignal));
      expect(control.complete).toHaveBeenCalledWith(expect.any(String), { outcome: "succeeded", inputTokens: 8, outputTokens: 4 });
      expect(upstream.requests).toHaveLength(1);
      const actual = upstream.requests[0]!;
      expect(actual.headers[provider === "anthropic" ? "x-api-key" : provider === "google" ? "x-goog-api-key" : "authorization"])
        .toBe(provider === "anthropic" || provider === "google" ? "organization-private-key" : "Bearer organization-private-key");
      expect(actual.body.tools ?? []).toHaveLength(0);
    });
  }
  it("上游失败只发送一次请求并保守结算；结算故障可见", async () => {
    const { execute, upstream, control } = await fixture();
    upstream.state.statusCode = 429;
    await expect(execute()).rejects.toMatchObject({ code: "MODEL_UPSTREAM_ERROR" });
    expect(upstream.requests).toHaveLength(1);
    expect(control.complete).toHaveBeenLastCalledWith(expect.any(String), { outcome: "failed", errorCode: "MODEL_UPSTREAM_ERROR" });
    upstream.state.statusCode = 200; control.complete.mockRejectedValueOnce(new Error("private-control-body"));
    await expect(execute()).rejects.toMatchObject({ code: "MODEL_USAGE_UNAVAILABLE" });
  });
  it("以同一请求和运行 ID 记录真实供应商状态与结算结果", async () => {
    const { execute, upstream, control } = await fixture();
    const runId = randomUUID();
    const requestId = randomUUID();
    const metricsToken = randomUUID();
    const logger = vi.spyOn(console, "info").mockImplementation(() => {});
    const sdkErrors = vi.spyOn(console, "error").mockImplementation(() => {});
    cleanup.push(async () => { logger.mockRestore(); sdkErrors.mockRestore(); });
    const trace = traceWorkflowRequests("agent", true);
    const metrics = createWorkflowMetricsMiddleware({ ORBIT_METRICS_TOKEN: metricsToken });
    const server = createServer((req, res) => metrics(req, res, () => trace(req, res, () => {
      associateWorkflowRun(runId);
      void execute(undefined, "private-prompt-2026", runId).then(
        () => { res.end(); },
        () => { res.writeHead(502).end(); },
      );
    })));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/workflow-runs`;
    const send = () => fetch(url, { method: "POST", headers: { "x-request-id": requestId } });

    upstream.state.statusCode = 429;
    expect((await send()).status).toBe(502);
    upstream.state.statusCode = 200;
    control.complete.mockRejectedValueOnce(new Error("private-control-body"));
    expect((await send()).status).toBe(502);
    expect((await send()).status).toBe(200);

    const lines = logger.mock.calls.flatMap(([line]) =>
      typeof line === "string" && line.includes('"event":"workflow.model_invocation"') ? [line] : []);
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ requestId, runId, invocationId: expect.any(String), upstreamStatus: 429,
        outcome: "failed", errorCode: "MODEL_UPSTREAM_ERROR", settlement: "recorded", durationMs: expect.any(Number) }),
      expect.objectContaining({ requestId, runId, upstreamStatus: 200, outcome: "succeeded", settlement: "failed" }),
      expect.objectContaining({ requestId, runId, upstreamStatus: 200, outcome: "succeeded", settlement: "recorded",
        usageKnown: true }),
    ]);
    for (const secret of ["private-prompt-2026", "private-control-body", "organization-private-key", "models.example", reference]) {
      expect(lines.join("\n")).not.toContain(secret);
    }
    expect(sdkErrors).not.toHaveBeenCalled();
    const response = await fetch(new URL("/internal/metrics", url), { headers: { Authorization: `Bearer ${metricsToken}` } });
    expect(response.status).toBe(200);
    const exposition = await response.text();
    expect(exposition).toContain('orbit_model_invocations_total{outcome="succeeded",settlement="failed",usage="known"}');
    expect(exposition).toContain('orbit_model_tokens_total{direction="output"}');
    expect(exposition).not.toContain(runId);
  });
  it("供应商不返回用量时保留 unknown，不把 SDK 聚合的空用量记成零", async () => {
    const { execute, control } = await fixture("openai-compatible", undefined, true);
    expect(await execute()).toEqual({ text: '{"text":"adapter-ok"}' });
    expect(control.complete).toHaveBeenCalledWith(expect.any(String), { outcome: "succeeded" });
  });
  it("取消与总超时终止挂起的上游并结算；超大输入在预留和读密钥前拒绝", async () => {
    const { execute, upstream, control, keys } = await fixture("openai-compatible", 300);
    upstream.state.hold = true;
    await expect(execute()).rejects.toMatchObject({ code: "MODEL_TIMEOUT" });
    expect(control.complete).toHaveBeenLastCalledWith(expect.any(String), { outcome: "failed", errorCode: "MODEL_TIMEOUT" });
    const controller = new AbortController(); const pending = execute(controller.signal);
    const cancelled = expect(pending).rejects.toMatchObject({ code: "MODEL_CANCELLED" });
    await vi.waitFor(() => expect(upstream.requests).toHaveLength(2)); controller.abort(); await cancelled;
    expect(control.complete).toHaveBeenLastCalledWith(expect.any(String), { outcome: "cancelled", errorCode: "MODEL_CANCELLED" });
    const calls = keys.read.mock.calls.length;
    await expect(execute(undefined, "中".repeat(6000))).rejects.toMatchObject({ code: "MODEL_INPUT_LIMIT" });
    expect(keys.read).toHaveBeenCalledTimes(calls);
  });
});
