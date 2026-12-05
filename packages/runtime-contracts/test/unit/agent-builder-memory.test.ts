import { expect, it } from "vitest";
import { parseBuilderMemory, parseBuilderContextSnapshot } from "../../src/agent-builder-memory.js";
const memory = { revision: 1, basedOnSessionRevision: 8, coveredThroughMessageId: "a3", summary: "保留术语", confirmedConstraints: [{ text: "保留 Orbit", sourceMessageId: "u0" }], openQuestions: [] };
it("设计记忆严格校验上限和来源字段", () => {
  expect(parseBuilderMemory(memory)).toEqual(memory);
  for (const value of [{ ...memory, revision: -1 }, { ...memory, summary: "" }, { ...memory, apiKey: "hidden" }, { ...memory, confirmedConstraints: [{ text: "确认", sourceMessageId: "" }] }, { ...memory, confirmedConstraints: Array(9).fill(memory.confirmedConstraints[0]) }]) expect(() => parseBuilderMemory(value)).toThrow();
});
it("上下文记录拒绝超预算、重复来源和错误估算策略", () => {
  const snapshot = { sessionRevision: 8, memoryRevision: 1, includedMessageIds: ["u4", "a4"], estimatedInputTokens: 2000, inputBudgetTokens: 7808, contextWindowTokens: 16000, outputReserveTokens: 4096, toolReserveTokens: 4096, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 1 };
  expect(parseBuilderContextSnapshot(snapshot)).toEqual(snapshot);
  for (const value of [{ ...snapshot, estimatedInputTokens: 8000 }, { ...snapshot, contextWindowTokens: 10000 }, { ...snapshot, includedMessageIds: ["u4", "u4"] }, { ...snapshot, estimator: "unknown" }]) expect(() => parseBuilderContextSnapshot(value)).toThrow();
});
