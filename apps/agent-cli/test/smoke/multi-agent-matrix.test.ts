import { expect, it, vi } from "vitest";
import { deriveChildAgentRunId } from "../../src/mastra/workflows/agent-node-executor.js";
import { createComposedAgentRuntime } from "../fixtures/composed-agent-runtime.js";

const payloads = [
  { id: "unicode", text: '你好\n"Orbit"\\路径 🛰️', count: 0, approved: false, optional: null },
  { id: "nested", customer: { name: "客户A", tags: ["urgent", "中文"], address: { city: "杭州" } }, items: [{ price: 12.5, quantity: 2 }], empty: [] },
  { id: "large", text: "多 Agent 字段交接；\n".repeat(250), metrics: { percent: 0.12, negative: -3, empty: "" } },
];

it.each([2, 3, 5])("%s 个不同 Agent 连续 3 轮交接保留原始值和执行顺序", async (count) => {
  const qa = await createComposedAgentRuntime({ count });
  try {
    for (const payload of payloads) {
      const run = await qa.finish((await qa.start(payload)).id);
      expect(run.status).toBe("succeeded");
      expect(run.output?.result).toEqual({ payload, trail: Array.from({ length: count }, (_, i) => i) });
      for (const [index, version] of qa.versions.entries()) {
        expect(run.nodeRuns[version.agentProfileId]?.input?.payload).toEqual(payload);
        expect(run.childRuns?.[deriveChildAgentRunId(run.id, version.agentProfileId, 1)]).toMatchObject({ status: "succeeded", agentVersion: { id: version.id } });
        expect(run.nodeRuns[version.agentProfileId]?.output?.result).toEqual({ payload, trail: Array.from({ length: index + 1 }, (_, i) => i) });
      }
    }
  } finally { await qa.close(); }
}, 30_000);

it("同一配置 3 批 × 4 并发运行不会串输入、结果或子 Agent 身份", async () => {
  const qa = await createComposedAgentRuntime();
  try {
    const identities = new Set<string>();
    for (let batch = 0; batch < 3; batch += 1) {
      const payloads = Array.from({ length: 4 }, (_, i) => ({ id: `batch-${batch}-run-${i}`, amount: i * 100 }));
      const runs = await Promise.all(payloads.map(async (payload) => qa.finish((await qa.start(payload)).id)));
      for (const [index, run] of runs.entries()) {
        expect(run.status).toBe("succeeded");
        expect(run.output?.result).toEqual({ payload: payloads[index], trail: [0, 1, 2] });
        const ids = Object.keys(run.childRuns ?? {});
        expect(ids).toHaveLength(3);
        for (const id of ids) { expect(identities.has(id)).toBe(false); identities.add(id); }
      }
    }
    expect(identities.size).toBe(36);
  } finally { await qa.close(); }
}, 30_000);

it.each([0, 1, 2])("第 %s 个 Agent 输出错误时两轮均定位失败、阻断下游并可恢复", async (failAt) => {
  const qa = await createComposedAgentRuntime({ failAt });
  try {
    for (let round = 0; round < 2; round += 1) {
      const before = qa.provider.requests.length;
      const run = await qa.finish((await qa.start({ id: `failure-${round}` })).id);
      expect(run.status).toBe("failed");
      expect(run.nodeRuns[`agent-${failAt}`]?.error?.code).toBe("WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID");
      expect(run.nodeRuns[`agent-${failAt}`]?.error?.details?.schemaDiagnostics).toBeInstanceOf(Array);
      for (let i = failAt + 1; i < 3; i += 1) expect(run.nodeRuns[`agent-${i}`]?.status).toBe("skipped");
      expect(qa.provider.requests.length - before).toBe(failAt + 1);
      expect(run.childRuns?.[deriveChildAgentRunId(run.id, `agent-${failAt}`, 1)]?.status).toBe("failed");
    }
    qa.recover();
    expect((await qa.finish((await qa.start({ id: "recovered" })).id)).status).toBe("succeeded");
  } finally { await qa.close(); }
}, 30_000);

it.each([0, 1, 2])("取消第 %s 个活动 Agent，两轮父子终态一致且之后可重新运行", async (holdAt) => {
  for (let round = 0; round < 2; round += 1) {
    const qa = await createComposedAgentRuntime({ holdAt });
    try {
      const pending = await qa.start({ id: `cancel-${holdAt}-${round}` });
      await vi.waitFor(() => expect(qa.provider.requests).toHaveLength(holdAt + 1), { timeout: 6000 });
      const run = await qa.runtime.cancel({ runId: pending.id });
      expect(run.status).toBe("cancelled");
      expect(run.nodeRuns[`agent-${holdAt}`]?.status).toBe("cancelled");
      const childId = deriveChildAgentRunId(run.id, `agent-${holdAt}`, 1);
      expect(run.childRuns?.[childId]?.status).toBe("cancelled");
      expect((await qa.agent.getRun(childId))?.status).toBe("cancelled");
      for (let i = 0; i < holdAt; i += 1) expect(run.nodeRuns[`agent-${i}`]?.status).toBe("succeeded");
      qa.recover();
      expect((await qa.finish((await qa.start({ id: "after-cancel" })).id)).status).toBe("succeeded");
    } finally { await qa.close(); }
  }
}, 30_000);

it.each([0, 1, 2])("第 %s 个 Agent 首次格式错误后重试，所有 attempt 都有终态且成功节点不残留旧错误", async (failFirstAt) => {
  const qa = await createComposedAgentRuntime({ failFirstAt });
  try {
    const payload = { id: `retry-${failFirstAt}`, value: 0 };
    const run = await qa.finish((await qa.start(payload)).id);
    expect(run.status).toBe("succeeded");
    expect(run.output?.result).toEqual({ payload, trail: [0, 1, 2] });
    expect(qa.provider.requests).toHaveLength(4);
    expect(Object.values(run.childRuns ?? {})).toHaveLength(4);
    expect(run.childRuns?.[deriveChildAgentRunId(run.id, `agent-${failFirstAt}`, 1)]?.status).toBe("failed");
    expect(run.childRuns?.[deriveChildAgentRunId(run.id, `agent-${failFirstAt}`, 2)]?.status).toBe("succeeded");
    expect(run.nodeRuns[`agent-${failFirstAt}`]?.error).toBeUndefined();
    expect(run.nodeRuns[`agent-${failFirstAt}`]?.attempt).toBe(2);
  } finally { await qa.close(); }
}, 30_000);
