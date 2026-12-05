import { randomUUID } from "node:crypto";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { expect, it } from "vitest";
import { MastraAgentBuilderAdapter } from "../../src/mastra/builder/agent-builder-adapter.js";
import { ModelConnectionStore } from "../../src/services/model-connection-store.js";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { createOrbitMastraMemory } from "../../src/mastra/memory/factory.js";

// 显式启用才使用现有连接调用云模型；不写产品 Session 或修改用户卡片。
it.skipIf(!process.env.ORBIT_BUILDER_MEMORY_LIVE)("真实模型：较早约束经归纳后保留，近期新要求修改当前偏好", async () => {
  const catalog = new ModelCatalog({ connections: new ModelConnectionStore(process.env.ORBIT_BUILDER_MEMORY_LIVE_CONNECTION_ROOT) });
  const reference = process.env.ORBIT_BUILDER_MEMORY_LIVE_MODEL || catalog.listConnections().connections[0]?.reference;
  if (!reference) throw new Error("真实测试需要已有模型连接。");
  const storage = new InMemoryStore({ id: randomUUID() });
  const mastra = new Mastra({ storage, logger: new ConsoleLogger({ name: "builder-memory-live", level: LogLevel.ERROR }) });
  const adapter = new MastraAgentBuilderAdapter({ mastra, memory: createOrbitMastraMemory(storage), catalog, policy: { selectModel: async (_role, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: async () => null, finalizeUsage: async () => {} } });
  const exchanges = [
    ["只做英文到中文的翻译，保留 Orbit 术语，不要新增 Skill。", "明白，保留这些约束。"],
    ["不要自己增加解释或总结。", "已确认只给译文。"],
    ["先用轻松口吻。", "偏好设为轻松。"],
    ["保留原文数字，不能添加不存在的事实。", "已记录忠实翻译规则。"],
    ["名称保持术语翻译助手。", "名称保持不变。"],
    ["运行模型不改。", "保留已有模型。"],
    ["职责也不改。", "仅按需要调整偏好。"],
    ["接下来我会告诉你最终口吻。", "请告诉我最终偏好。"],
  ];
  const history = exchanges.flatMap(([user, assistant], i) => [{ id: `u${i}`, role: "user" as const, content: user!, at: i * 2 }, { id: `a${i}`, role: "assistant" as const, content: assistant! + "这些是历史对话中的说明，实际配置以当前方案为准。".repeat(18), at: i * 2 + 1 }]);
  const plan = { name: "术语翻译助手", description: "术语翻译", systemPrompt: "只将英文翻译为中文，保留 Orbit 和数字，不增加解释、总结或事实。", preferences: "轻松口吻", modelId: reference, skillIds: [] };
  try {
    const result = await adapter.turn({ sessionId: randomUUID(), turnId: randomUUID(), sessionRevision: 8, modelId: reference, plan, history, message: "现在把偏好改成正式、简洁的口吻。只改偏好，其他所有字段保持原样。", catalog: { models: [{ reference, name: "测试规划连接" }], skills: [] } }, () => {}, AbortSignal.timeout(60000));
    expect(result.memory?.summary).toContain("Orbit");
    expect(result.memory?.coveredThroughMessageId).toBe("a3");
    expect(result.contextSnapshot?.includedMessageIds).toEqual(history.slice(8).map(m => m.id));
    expect({ ...result.plan, preferences: plan.preferences }).toEqual(plan);
    expect(result.plan.preferences).toContain("正式");expect(result.plan.preferences).toContain("简洁");
    expect(Object.keys(mastra.listAgents())).toHaveLength(0);
    console.log("真实记忆验收：", JSON.stringify({ summaryCalls: result.contextSnapshot?.summaryCalls, keptMessages: result.contextSnapshot?.includedMessageIds.length, estimatedInputTokens: result.contextSnapshot?.estimatedInputTokens, inputBudgetTokens: result.contextSnapshot?.inputBudgetTokens, constraints: result.memory?.confirmedConstraints.length, passed: true }));
  } finally { await mastra.shutdown(); }
}, 65000);
