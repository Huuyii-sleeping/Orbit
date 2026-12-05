import { expect, it } from "vitest";
import { builderPendingHistory, validateBuilderMemoryResult } from "../../../src/agent-builder/builder-memory-state.js";
import type { AgentBuilderSession, AgentBuilderTurnResult } from "@orbit/runtime-contracts";
const messages = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? "assistant" as const : "user" as const, content: i === 0 ? "保留术语" : `消息${i}`, at: i }));
const plan = { name: "翻译", description: "", systemPrompt: "翻译", preferences: "", modelId: "qa", skillIds: [] };
const session: AgentBuilderSession = { id: "s", title: "设计", revision: 6, modelId: "qa", plan, messages, operations: [], agentId: "a", createdAt: 0, updatedAt: 0 };
const memory = { revision: 1, basedOnSessionRevision: 6, coveredThroughMessageId: "m3", summary: "翻译设计", confirmedConstraints: [{ text: "保留术语", sourceMessageId: "m0" }], openQuestions: [] };
const result: AgentBuilderTurnResult = { text: "完成", plan, operations: [], skillVersion: "v1", memory, contextSnapshot: { sessionRevision: 6, memoryRevision: 1, coveredThroughMessageId: "m3", includedMessageIds: messages.slice(4).map(m => m.id), estimatedInputTokens: 100, inputBudgetTokens: 9856, contextWindowTokens: 16000, outputReserveTokens: 2048, toolReserveTokens: 4096, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 1 } };
it("持久化完整历史，但上游只收到未覆盖正文，剥离前后方案等审计字段", () => {
  const saved = { ...session, memory };
  saved.messages[4] = { ...saved.messages[4]!, planBefore: plan };
  const history = builderPendingHistory(saved);
  expect(history.map(m => m.id)).toEqual(messages.slice(4).map(m => m.id));
  expect(history[0]).not.toHaveProperty("planBefore");expect(saved.messages).toHaveLength(12);
  expect(validateBuilderMemoryResult(session, result).memory).toEqual(memory);
});
it("旧修订、历史缺口、虚构来源和半个回合覆盖必须拒绝", () => {
  const variants = [
    { ...result, contextSnapshot: { ...result.contextSnapshot!, sessionRevision: 5 } },
    { ...result, contextSnapshot: { ...result.contextSnapshot!, includedMessageIds: ["m6", "m7"] } },
    { ...result, memory: { ...memory, coveredThroughMessageId: "m2" } },
    { ...result, memory: { ...memory, confirmedConstraints: [{ text: "消息1", sourceMessageId: "m1" }] } },
    { ...result, memory: { ...memory, confirmedConstraints: [{ text: "虚构要求", sourceMessageId: "m0" }] } },
  ];
  for (const value of variants) expect(() => validateBuilderMemoryResult(session, value)).toThrow();
  expect(session.memory).toBeUndefined();
});
it("原样复用摘要允许，摘要回退或缺失上下文记录不允许", () => {
  const next = { ...session, memory };
  expect(validateBuilderMemoryResult(next, { ...result, contextSnapshot: { ...result.contextSnapshot!, summaryCalls: 0 } }).memory).toEqual(memory);
  expect(() => validateBuilderMemoryResult(next, { ...result, memory: { ...memory, summary: "擅自改写" }, contextSnapshot: { ...result.contextSnapshot!, summaryCalls: 0 } })).toThrow();
  expect(() => validateBuilderMemoryResult(session, { text: "完成", plan, operations: [], skillVersion: "v1" })).toThrow();
});
