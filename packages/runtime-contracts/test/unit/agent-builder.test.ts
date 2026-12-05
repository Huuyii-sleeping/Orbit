import { expect, it } from "vitest";
import { agentBuilderPrompt, readAgentBuilderPrompt, parseAgentBuilderPlan, parseAgentBuilderResult, readAgentBuilderEvents } from "../../src/agent-builder.js";
const plan = { name: "翻译", description: "", systemPrompt: "翻译", preferences: "", modelId: "qa", skillIds: [] };
const result = { text: "已更新", plan, operations: [], skillVersion: "agent-authoring@1.0.0" };
async function read(text: string, chunkSize = 13) {
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream<Uint8Array>({ start(controller) { for (let i = 0; i < bytes.length; i += chunkSize) controller.enqueue(bytes.slice(i, i + chunkSize));controller.close(); } });
  const events = [];
  for await (const event of readAgentBuilderEvents(stream)) events.push(event);
  return events;
}
it("按字节拆分中文流后仍可读取完整回复", async () => {
  expect(await read(JSON.stringify({ type: "result", result }) + "\n", 1)).toEqual([{ type: "result", result }]);
});
it("方案拒绝越权字段和原型键", () => {
  for (const extra of ['"allowedToolIds":["bash"]', '"apiKey":"secret"', '"__proto__":{}', '"constructor":"x"']) {
    expect(() => parseAgentBuilderPlan(JSON.parse(JSON.stringify(plan).slice(0, -1) + ',' + extra + '}'))).toThrow();
  }
});
it("完整结果拒绝空回复、过多工具、伪造操作和不合法字段", () => {
  for (const invalid of [
    { ...result, text: " " }, { ...result, skillVersion: null },
    { ...result, operations: [{ tool: "bash", status: "succeeded", detail: "x", fields: [] }] },
    { ...result, operations: [{ tool: "update_agent_plan", status: "succeeded", detail: "x", fields: ["apiKey"] }] },
    { ...result, operations: Array(13).fill({ tool: "read_agent_plan", status: "succeeded", detail: "x", fields: [] }) },
  ]) expect(() => parseAgentBuilderResult(invalid)).toThrow();
});
it("畸形或截断流明确失败，不把工具伪装成成功", async () => {
  for (const event of [{ type: "text", delta: {} }, { type: "operation", operation: { tool: "bash" } }, { type: "result", result: { ...result, text: "" } }, { type: "error", message: {} }, { type: "unknown" }]) {
    await expect(read(JSON.stringify(event) + "\n")).rejects.toThrow();
  }
  await expect(read(JSON.stringify({ type: "result", result }))).rejects.toThrow(/完整/);
});

it("偏好明确覆盖旧的表达模板，恢复后职责和偏好不重复累积", () => {
  const designed = { ...plan, systemPrompt: "按编号列表输出。", preferences: "按两列表格输出。" };
  const prompt = agentBuilderPrompt(designed);
  expect(prompt).toContain("覆盖职责中的默认表达方式");
  expect(readAgentBuilderPrompt(prompt)).toEqual({ systemPrompt: designed.systemPrompt, preferences: designed.preferences });
  expect(readAgentBuilderPrompt(designed.systemPrompt + "\n\n行为偏好：\n" + designed.preferences)).toEqual({ systemPrompt: designed.systemPrompt, preferences: designed.preferences });
});

it("最大长度的职责与偏好合成后仍在卡片 1600 字限制内", () => {
  expect(agentBuilderPrompt({ ...plan, systemPrompt: '职'.repeat(1300), preferences: '好'.repeat(240) }).length).toBeLessThanOrEqual(1600);
});

it("长会话的完整 session 和同一网络分片中的多个事件都能读取，单帧仍有上限", async () => {
  const session = { id: "session", messages: Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? "assistant" : "user", content: "历史正文".repeat(3000), at: i })) };
  const frame = JSON.stringify({ type: "session", session }) + "\n";
  expect(frame.length).toBeGreaterThan(200_000);
  expect(await read(frame, frame.length)).toEqual([{ type: "session", session }]);
  const event = { type: "text", delta: "x".repeat(1000) };
  const combined = (JSON.stringify(event) + "\n").repeat(2500);
  expect(await read(combined, combined.length)).toHaveLength(2500);
  await expect(read(JSON.stringify({ type: "session", session: { content: "x".repeat(2_000_001) } }) + "\n", 100_000)).rejects.toThrow("过长");
});
