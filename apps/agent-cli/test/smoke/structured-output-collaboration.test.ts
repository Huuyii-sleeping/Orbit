import { expect, it, vi } from "vitest";
import { createComposedAgentRuntime } from "../fixtures/composed-agent-runtime.js";
import { parallelAgentWorkflow, conditionalAgentWorkflow } from "../fixtures/collaboration-workflows.js";

it("三个 Agent 使用固定的 Mastra 输出方式串行交接，不多发模型请求", async () => {
  const qa = await createComposedAgentRuntime();
  try {
    for (const version of qa.versions) version.outputMode = "native";
    const started = await qa.start({ amount: 0, enabled: false, nested: { tags: [] } });
    const run = await qa.finish(started.id);
    expect(run.status).toBe("succeeded");
    expect(run.output).toMatchObject({ result: { payload: { amount: 0, enabled: false, nested: { tags: [] } }, trail: [0, 1, 2] } });
    expect(qa.provider.requests).toHaveLength(3);
    for (const request of qa.provider.requests) expect(request.body.response_format?.type).toBe("json_schema");
  } finally { await qa.close(); }
});

it.each([true, false])("Mastra 输出 approved=%s 保持条件分支选择和未选分支跳过", async (approved) => {
  const qa = await createComposedAgentRuntime({ count: 4 });
  try {
    for (const version of qa.versions) version.outputMode = "native";
    const started = await qa.runtime.start({ workflow: conditionalAgentWorkflow(qa.versions), mode: "draft", agentDependencies: qa.versions, inputs: { payload: { approved } }, requestContext: { ownerId: "qa" } });
    const run = await qa.finish(started.id);
    expect(run.status).toBe("succeeded");
    expect(run.nodeRuns.condition.output?.selected).toBe(String(approved));
    expect(run.nodeRuns["agent-1"].status).toBe(approved ? "skipped" : "succeeded");
    expect(qa.provider.requests).toHaveLength(approved ? 2 : 3);
  } finally { await qa.close(); }
});

it("collect 并行中原生输出失败被汇总，兼容模式分支与报告正常完成", async () => {
  const qa = await createComposedAgentRuntime({ count: 4, failAt: 1 });
  try {
    qa.versions[1].outputMode = "native";
    qa.versions[2].outputMode = "native";
    const started = await qa.runtime.start({ workflow: parallelAgentWorkflow(qa.versions), mode: "draft", agentDependencies: qa.versions, inputs: { payload: { id: "mixed" } }, requestContext: { ownerId: "qa" } });
    const run = await qa.finish(started.id);
    expect(run.status).toBe("succeeded");
    expect(run.nodeRuns["agent-1"].status).toBe("failed");
    expect(run.nodeRuns["agent-3"].input?.branches).toMatchObject({
      "branch-0": { status: "succeeded" }, "branch-1": { status: "failed" }, "branch-2": { status: "succeeded" },
    });
    expect(qa.provider.requests).toHaveLength(4);
    expect(qa.provider.requests.filter((request) => request.body.response_format)).toHaveLength(2);
  } finally { await qa.close(); }
});

it("结构化输出失败重试使用新 child，取消并行原生 Agent 后可再次运行", async () => {
  const qa = await createComposedAgentRuntime({ count: 1, failFirstAt: 0 });
  try {
    qa.versions[0].outputMode = "native";
    const started = await qa.start({ id: "retry" });
    const run = await qa.finish(started.id);
    expect(run.status).toBe("succeeded");
    expect(qa.provider.requests).toHaveLength(2);
    expect(Object.values(run.childRuns ?? {}).map((child) => child.status).sort()).toEqual(["failed", "succeeded"]);
  } finally { await qa.close(); }
  const cancelling = await createComposedAgentRuntime({ count: 4, holdAt: 0 });
  try {
    for (const version of cancelling.versions) version.outputMode = "native";
    const draft = parallelAgentWorkflow(cancelling.versions, 2);
    const command = { workflow: draft, mode: "draft" as const, agentDependencies: cancelling.versions, inputs: { payload: { id: "cancel" } }, requestContext: { ownerId: "qa" } };
    const started = await cancelling.runtime.start(command);
    await vi.waitFor(() => expect(cancelling.provider.requests).toHaveLength(2));
    await cancelling.runtime.cancel({ runId: started.id });
    expect((await cancelling.finish(started.id)).status).toBe("cancelled");
    expect(cancelling.provider.requests).toHaveLength(2);
    cancelling.recover();
    const next = await cancelling.runtime.start(command);
    expect((await cancelling.finish(next.id)).status).toBe("succeeded");
  } finally { await cancelling.close(); }
}, 15_000);
