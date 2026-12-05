import { randomUUID } from "node:crypto";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { expect, it } from "vitest";
import { MastraAgentBuilderAdapter } from "../../src/mastra/builder/agent-builder-adapter.js";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { createOrbitMastraMemory } from "../../src/mastra/memory/factory.js";
import { startModelProvider } from "../fixtures/model-provider.js";
import type { AgentBuilderTurnInput } from "@orbit/runtime-contracts";
for (const protocol of ["openai-compatible", "openai", "anthropic", "google", "deepseek"]) {
  it(`${protocol}: 真实 Mastra 归纳、近期窗口、复用摘要及非法归纳拒绝`, async () => {
    let invalid = false;
    const provider = await startModelProvider({ textOnly: true, text: body => {
      if (JSON.stringify(body).includes("你只归纳历史设计资料")) return invalid ? '{"summary":"不完整"}' : JSON.stringify({ summary: "用户要求保留 Orbit 术语，设计翻译助手。", confirmedConstraints: [{ text: "保留 Orbit 术语", sourceMessageId: "m0" }], openQuestions: [] });
      return "依据已确认要求继续设计。";
    } });
    const storage = new InMemoryStore({ id: randomUUID() });
    const mastra = new Mastra({ storage, logger: new ConsoleLogger({ name: "builder-memory", level: LogLevel.ERROR }) });
    const memory = createOrbitMastraMemory(storage);
    const adapter = new MastraAgentBuilderAdapter({ mastra, memory, catalog: new ModelCatalog({ env: { TEST_KEY: "fixture-key" }, config: { providers: { fixture: { provider: protocol, baseUrl: provider.baseUrl, apiKeyEnv: "TEST_KEY" } } } }), policy: { selectModel: async (_role, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: async () => null, finalizeUsage: async () => {} } });
    const history = Array.from({ length: 16 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? "assistant" as const : "user" as const, content: i === 0 ? "保留 Orbit 术语" : `OLD_DETAIL_${i} ${"确认设计细节".repeat(100)}`, at: i }));
    const input: AgentBuilderTurnInput = { sessionId: randomUUID(), turnId: randomUUID(), sessionRevision: 8, modelId: "fixture/test-model", message: "改成正式口吻，不修改职责", plan: { name: "翻译", description: "", systemPrompt: "翻译", preferences: "", modelId: "fixture/test-model", skillIds: [] }, history, catalog: { models: [{ reference: "fixture/test-model", name: "测试" }], skills: [] } };
    try {
      const first = await adapter.turn(input, () => {}, new AbortController().signal);
      expect(Number(first.memory?.coveredThroughMessageId.slice(1))).toBeGreaterThanOrEqual(7);
      expect(Number(first.memory?.coveredThroughMessageId.slice(1)) % 2).toBe(1);
      const summaryCalls = first.contextSnapshot!.summaryCalls;
      expect(summaryCalls).toBeGreaterThanOrEqual(1);
      expect(first.memory?.revision).toBe(summaryCalls);
      expect(first.contextSnapshot!.estimatedInputTokens).toBeLessThanOrEqual(first.contextSnapshot!.inputBudgetTokens);
      expect(provider.requests).toHaveLength(summaryCalls + 1);
      const summaryBody = JSON.stringify(provider.requests.slice(0, summaryCalls).map(request => request.body)), mainBody = JSON.stringify(provider.requests.at(-1)!.body);
      expect(summaryBody).not.toContain('"name":"update_agent_plan"');
      expect(mainBody).toContain("保留 Orbit 术语");expect(mainBody).not.toContain("OLD_DETAIL_1 ");expect(mainBody).toContain("OLD_DETAIL_15");expect(mainBody).toContain("改成正式口吻");
      expect(Object.keys(mastra.listAgents())).toHaveLength(0);
      const next = await adapter.turn({ ...input, turnId: randomUUID(), sessionRevision: 9, history: history.filter(m => first.contextSnapshot!.includedMessageIds.includes(m.id)), memory: first.memory }, () => {}, new AbortController().signal);
      expect(next.contextSnapshot?.summaryCalls).toBe(0);expect(provider.requests).toHaveLength(summaryCalls + 2);
      invalid = true;
      await expect(adapter.turn({ ...input, turnId: randomUUID() }, () => {}, new AbortController().signal)).rejects.toThrow();
      expect(provider.requests).toHaveLength(summaryCalls + 3);
      expect(Object.keys(mastra.listAgents())).toHaveLength(0);
      expect(await memory.getThreadById({ threadId: `builder:${input.sessionId}:${input.turnId}` })).toBeNull();
    } finally { await mastra.shutdown();await provider.close(); }
  }, 15000);
}
it("工具目录返回过大时逐步预算检查中止，不能静默裁剪继续写方案", async () => {
  const provider = await startModelProvider({ tool: { name: "read_builder_catalog", input: {} }, text: () => "不应到达这里" });
  const storage = new InMemoryStore({ id: randomUUID() });
  const mastra = new Mastra({ storage, logger: new ConsoleLogger({ name: "builder-budget", level: LogLevel.ERROR }) });
  const adapter = new MastraAgentBuilderAdapter({ mastra, memory: createOrbitMastraMemory(storage), catalog: new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } }), policy: { selectModel: async (_role, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: async () => null, finalizeUsage: async () => {} } });
  try {
    await expect(adapter.turn({ sessionId: randomUUID(), turnId: randomUUID(), modelId: "fixture/test-model", message: "读取目录", plan: { name: "设计", description: "", systemPrompt: "设计", preferences: "", modelId: "fixture/test-model", skillIds: [] }, history: [], catalog: { models: [], skills: Array.from({ length: 100 }, (_, i) => ({ id: `s${i}`, name: "技能", description: "这是需要检查的技能描述".repeat(35) })) } }, () => {}, new AbortController().signal)).rejects.toThrow("上下文预算");
    expect(provider.requests).toHaveLength(1);
    expect(Object.keys(mastra.listAgents())).toHaveLength(0);
  } finally { await mastra.shutdown();await provider.close(); }
});
