import { randomUUID } from "node:crypto";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { expect, it, vi } from "vitest";
import type { AgentRuntimeEvent, GenerateAgentCommand } from "@orbit/runtime-contracts";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { MastraAgentDefinitionRegistry } from "../../src/mastra/agents/definition-registry.js";
import { OrbitMastraAgentExecutionResolver } from "../../src/mastra/agents/execution-resolver.js";
import { MastraAgentRuntimeAdapter } from "../../src/mastra/adapters/agent-runtime-adapter.js";
import { startModelProvider } from "../fixtures/model-provider.js";

async function setup(protocol: string, tool = false) {
  const provider = await startModelProvider({ textOnly: !tool, text: () => '{"text":"structured-ok"}' });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "structured-output", level: LogLevel.ERROR }) });
  const execute = vi.fn(async ({ value }: { value: string }) => ({ text: value }));
  const catalog = new ModelCatalog({ env: { TEST_KEY: "fixture-only" }, config: {
    providers: { fixture: { provider: protocol, baseUrl: provider.baseUrl, apiKeyEnv: "TEST_KEY" } },
    models: { worker: { provider: "fixture", modelId: "test-model" } },
  } });
  const runtime = new MastraAgentRuntimeAdapter({ persistenceEnabled: false, resolver: new OrbitMastraAgentExecutionResolver({
    registry: new MastraAgentDefinitionRegistry({ mastra }), modelCatalog: catalog, defaultModel: "worker",
    modelPolicyService: { selectModel: vi.fn(async (_role, model) => ({ model, budgetAction: "allow" as const })), selectFallbackModel: vi.fn(), finalizeUsage: vi.fn() },
    promptSource: { core: "Return the requested structured result.", tools: [], skills: [], rules: [] },
    resolveTools: async () => tool ? { echo: createTool({ id: "echo", description: "Echo", inputSchema: z.object({ value: z.string() }), execute }) } : {},
  }) });
  const command: GenerateAgentCommand = { agentId: "structured", agentVersion: "v1", sessionId: "s", threadId: "t", resourceId: "r", memory: false,
    messages: [{ role: "user", content: "Return structured-ok." }], requestContext: { ownerId: "qa" },
    policy: { allowedToolIds: tool ? ["echo"] : [], allowedSkillIds: [] },
    structuredOutput: { schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false } },
  };
  return { runtime, provider, command, execute, close: async () => { await mastra.shutdown(); await provider.close(); } };
}

for (const protocol of ["openai-compatible", "openai", "anthropic", "google", "deepseek"]) {
  it(`${protocol} 通过 Mastra 下发结构化格式，生成和流式结果均可交接`, async () => {
    const env = await setup(protocol);
    try {
      const generated = await env.runtime.generate(env.command);
      expect(generated.status, generated.error?.message).toBe("succeeded");
      expect(JSON.parse(generated.text)).toEqual({ text: "structured-ok" });
      expect(generated.toolExecutions).toEqual([]);
      const events: AgentRuntimeEvent[] = [];
      for await (const event of env.runtime.stream({ ...env.command, runId: randomUUID() })) events.push(event);
      const final = events.find((event) => event.type === "run.final");
      expect(final?.type === "run.final" && final.result.status).toBe("succeeded");
      if (final?.type === "run.final") expect(JSON.parse(final.result.text)).toEqual({ text: "structured-ok" });
      expect(events.some((event) => event.type === "tool.call" && event.toolId === "json")).toBe(false);
      expect(env.provider.requests).toHaveLength(2);
      for (const { body } of env.provider.requests) {
        const format = body.response_format ?? body.text?.format ?? body.generationConfig?.responseSchema ?? body.output_config?.format ?? body.output_format ?? body.tools?.find((tool: { name: string }) => tool.name === "json")?.input_schema;
        expect(format).toBeTruthy();
        if (protocol === "deepseek") expect(format).toEqual({ type: "json_object" });
        else expect(JSON.stringify(format)).toContain('"text"');
      }
    } finally { await env.close(); }
  }, 15_000);
}

it("原生输出与工具循环共用一次 Agent 运行", async () => {
  const env = await setup("openai-compatible", true);
  try {
    const result = await env.runtime.generate(env.command);
    expect(result.status, result.error?.message).toBe("succeeded");
    expect(env.execute).toHaveBeenCalledTimes(1);
    expect(env.provider.requests).toHaveLength(2);
    expect(JSON.parse(result.text)).toEqual({ text: "structured-ok" });
    const events: AgentRuntimeEvent[] = [];
    for await (const event of env.runtime.stream({ ...env.command, runId: randomUUID() })) events.push(event);
    expect(events.at(-1)).toMatchObject({ type: "run.final", result: { status: "succeeded", text: '{"text":"structured-ok"}' } });
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ type: "tool.result", result: expect.objectContaining({ toolId: "echo", status: "succeeded" }) })]));
    expect(env.execute).toHaveBeenCalledTimes(2);
    expect(env.provider.requests).toHaveLength(4);
  } finally { await env.close(); }
});

it("上游拒绝原生格式时失败可见，不补发提示词降级请求", async () => {
  const env = await setup("openai-compatible");
  try {
    env.provider.state.statusCode = 400;
    env.provider.state.errorMessage = "response_format json_schema is not supported";
    const result = await env.runtime.generate(env.command);
    expect(result.status).toBe("failed");
    expect(result.error?.message).toMatch(/response_format|structured|结构化/i);
    expect(env.provider.requests).toHaveLength(1);
  } finally { await env.close(); }
});

it("无效结构化结果流收敛失败，取消后仍可重新运行", async () => {
  const env = await setup("openai-compatible");
  try {
    env.command.structuredOutput!.schema.required = ["missing"];
    const events: AgentRuntimeEvent[] = [];
    for await (const event of env.runtime.stream({ ...env.command, runId: randomUUID() })) events.push(event);
    expect(events.find((event) => event.type === "run.final")).toMatchObject({ result: { status: "failed" } });
    env.command.structuredOutput!.schema.required = ["text"];
    env.provider.state.hold = true;
    const id = randomUUID();
    const observing = (async () => { const all: AgentRuntimeEvent[] = []; for await (const event of env.runtime.stream({ ...env.command, runId: id })) all.push(event); return all; })();
    await vi.waitFor(() => expect(env.provider.requests.length).toBeGreaterThan(1));
    expect((await env.runtime.cancel({ runId: id })).status).toBe("cancelled");
    expect((await observing).at(-1)).toMatchObject({ type: "run.final", result: { status: "cancelled" } });
    env.provider.state.hold = false;
    expect((await env.runtime.generate(env.command)).status).toBe("succeeded");
  } finally { await env.close(); }
}, 15_000);


it("同一个 Agent 交替使用结构化与普通模式时不污染下一次调用", async () => {
  const env = await setup("openai-compatible");
  try {
    for (const native of [true, false, true, false]) {
      const before = env.provider.requests.length;
      const result = await env.runtime.generate({ ...env.command, structuredOutput: native ? env.command.structuredOutput : undefined });
      expect(result.status).toBe("succeeded");
      expect(env.provider.requests).toHaveLength(before + 1);
      if (native) expect(env.provider.requests[before].body.response_format?.type).toBe("json_schema");
      else expect(env.provider.requests[before].body.response_format).toBeUndefined();
    }
  } finally { await env.close(); }
});
