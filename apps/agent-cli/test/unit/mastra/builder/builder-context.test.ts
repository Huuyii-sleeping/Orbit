import { expect, it, vi } from "vitest";
import { prepareBuilderContext } from "../../../../src/mastra/builder/builder-context.js";
import type { AgentBuilderMessage } from "@orbit/runtime-contracts";
const history = Array.from({ length: 16 }, (_, i): AgentBuilderMessage => ({ id: `m${i}`, role: i % 2 ? "assistant" : "user", content: i === 0 ? "保留 Orbit 术语" : `消息 ${i} ${"说明".repeat(160)}`, at: i }));
const base = { history, plan: { name: "翻译", description: "", systemPrompt: "翻译", preferences: "", modelId: "qa", skillIds: [] }, message: "只改口吻", skillBlocks: ["配置助手"], toolTokens: 500, contextWindow: 16000, sessionRevision: 8 };
it("长会话只传摘要和最近完整回合，原始历史保持不变", async () => {
  const summarize = vi.fn(async () => ({ summary: "用户需要翻译助手，保留术语。", confirmedConstraints: [{ text: "保留 Orbit 术语", sourceMessageId: "m0" }], openQuestions: [] }));
  const result = await prepareBuilderContext(base, summarize, new AbortController().signal);
  expect(summarize).toHaveBeenCalledOnce();
  expect(result.history.map(m => m.id)).toEqual(history.slice(-8).map(m => m.id));
  expect(result.memory?.coveredThroughMessageId).toBe("m7");
  expect(result.snapshot.includedMessageIds).toHaveLength(8);
  expect(result.snapshot.estimatedInputTokens).toBeLessThanOrEqual(result.snapshot.inputBudgetTokens);
  expect(history).toHaveLength(16);
});
it("短会话不调用摘要；摘要失败不能静默丢弃旧历史", async () => {
  const summarize = vi.fn(async () => { throw new Error("summary unavailable"); });
  const short = await prepareBuilderContext({ ...base, history: history.slice(0, 4) }, summarize, new AbortController().signal);
  expect(short.history).toHaveLength(4);expect(summarize).not.toHaveBeenCalled();
  await expect(prepareBuilderContext(base, summarize, new AbortController().signal)).rejects.toThrow("summary unavailable");
});
it("预算包含当前方案、工具与输出预留，不能为了放下历史截断本轮需求", async () => {
  await expect(prepareBuilderContext({ ...base, toolTokens: 20000 }, vi.fn(), new AbortController().signal)).rejects.toThrow("预算");
});
it("停止后不能返回候选记忆；不完整历史必须明确拒绝", async () => {
  const controller = new AbortController();controller.abort();
  await expect(prepareBuilderContext(base, vi.fn(), controller.signal)).rejects.toThrow();
  await expect(prepareBuilderContext({ ...base, history: history.slice(1) }, vi.fn(), new AbortController().signal)).rejects.toThrow("完整回合");
});
it("已覆盖历史不重复摘要，最新原文保留在摘要之后", async () => {
  const summarize = vi.fn(async () => ({ summary: "保留术语", confirmedConstraints: [{ text: "保留 Orbit 术语", sourceMessageId: "m0" }], openQuestions: [] }));
  const first = await prepareBuilderContext(base, summarize, new AbortController().signal);
  summarize.mockClear();
  const next = await prepareBuilderContext({ ...base, history: first.history, memory: first.memory, sessionRevision: 9, message: "现在只改成正式风格" }, summarize, new AbortController().signal);
  expect(summarize).not.toHaveBeenCalled();expect(next.memory).toEqual(first.memory);
  expect(next.messages.at(-1)?.content).toBe("现在只改成正式风格");
  expect(next.snapshot.summaryCalls).toBe(0);
});
it("拒绝把模型建议或不存在的消息当成用户确认", async () => {
  for (const fact of [{ text: "消息 1", sourceMessageId: "m1" }, { text: "用户确认不存在的内容", sourceMessageId: "m0" }]) {
    await expect(prepareBuilderContext(base, async () => ({ summary: "历史摘要", confirmedConstraints: [fact], openQuestions: [] }), new AbortController().signal)).rejects.toThrow("原文依据");
  }
});
it("分批覆盖超长历史，摘要调用取消时不改变输入记忆", async () => {
  const controller = new AbortController();
  const memory = { revision: 1, basedOnSessionRevision: 0, coveredThroughMessageId: "old", summary: "旧约束", confirmedConstraints: [], openQuestions: [] };
  const before = structuredClone(memory);
  await expect(prepareBuilderContext({ ...base, memory }, async () => { controller.abort();return { summary: "候选摘要", confirmedConstraints: [], openQuestions: [] }; }, controller.signal)).rejects.toThrow();
  expect(memory).toEqual(before);
});
it("预算挤压近期窗口时先归纳完整旧回合，长历史分批覆盖且无缺口", async () => {
  const many = Array.from({ length: 60 }, (_, i): AgentBuilderMessage => ({ id: `long${i}`, role: i % 2 ? "assistant" : "user", content: `历史${i} ${"具体要求和业务解释".repeat(90)}`, at: i }));
  const summarized: string[] = [];
  const result = await prepareBuilderContext({ ...base, history: many }, async (_previous, batch) => {
    summarized.push(...batch.map(m => m.id));return { summary: "用户在逐轮完善配置，依据最新方案和新需求执行。", confirmedConstraints: [], openQuestions: [] };
  }, new AbortController().signal);
  expect(result.snapshot.summaryCalls).toBeGreaterThan(1);
  expect([...summarized, ...result.history.map(m => m.id)]).toEqual(many.map(m => m.id));
  expect(result.history.length % 2).toBe(0);
  expect(result.snapshot.estimatedInputTokens).toBeLessThanOrEqual(result.snapshot.inputBudgetTokens);
});
it("很多简短确认且预算充足时不强迫摘要，避免反而增加成本", async () => {
  const tiny = Array.from({ length: 20 }, (_, i): AgentBuilderMessage => ({ id: `tiny${i}`, role: i % 2 ? "assistant" : "user", content: i % 2 ? "收到" : "好", at: i }));
  const summarize = vi.fn();
  const result = await prepareBuilderContext({ ...base, history: tiny }, summarize, new AbortController().signal);
  expect(summarize).not.toHaveBeenCalled();expect(result.history).toEqual(tiny);
});
