import { expect, it, vi } from "vitest";
import { builtinNodeRegistry } from "@orbit/workflow-core";
import { createComposedAgentRuntime } from "../fixtures/composed-agent-runtime.js";
import { parallelAgentWorkflow, conditionalAgentWorkflow, collaborationNode, collaborationEdge, resultBinding } from "../fixtures/collaboration-workflows.js";

it.each([1, 2, 3])("三个不同 Agent 并行受限 concurrency=%s，按分支汇总后再执行报告", async (concurrency) => {
  let active = 0, peak = 0;
  const qa = await createComposedAgentRuntime({ count: 4, respond: async (role, input) => {
    if (role < 3) { active++; peak = Math.max(active, peak); await new Promise((resolve) => setTimeout(resolve, 50)); active--; }
    return JSON.stringify({ payload: role === 3 ? input : input.payload, trail: [role] });
  } });
  try {
    const workflow = parallelAgentWorkflow(qa.versions, concurrency);
    const started = await qa.runtime.start({ workflow, mode: "draft", agentDependencies: qa.versions, inputs: { payload: { id: `parallel-${concurrency}`, amount: 0 } }, requestContext: { ownerId: "qa" } });
    const run = await qa.finish(started.id);
    expect(run.status).toBe("succeeded");
    expect(peak).toBe(concurrency);
    expect(qa.provider.requests).toHaveLength(4);
    const branches = run.nodeRuns["agent-3"]?.input?.branches as Record<string, any>;
    for (let index = 0; index < 3; index++) {
      expect(branches[`branch-${index}`]).toEqual({ status: "succeeded", output: { result: { payload: { id: `parallel-${concurrency}`, amount: 0 }, trail: [index] } } });
    }
    expect(Object.values(run.childRuns ?? {})).toHaveLength(4);
    expect(Object.values(run.childRuns ?? {}).every((child) => child.status === "succeeded")).toBe(true);
  } finally { await qa.close(); }
}, 15_000);

it("并行单分支 schema 失败不终止其他分支，报告收到明确错误且原失败节点保留终态", async () => {
  const qa = await createComposedAgentRuntime({ count: 4, failAt: 1, respond: (role, input) => JSON.stringify({ payload: role === 3 ? input : input.payload, trail: [role] }) });
  try {
    const started = await qa.runtime.start({ workflow: parallelAgentWorkflow(qa.versions), mode: "draft", agentDependencies: qa.versions, inputs: { payload: { id: "partial" } }, requestContext: { ownerId: "qa" } });
    const run = await qa.finish(started.id);
    expect(run.status).toBe("succeeded");
    expect(run.nodeRuns["agent-1"]?.status).toBe("failed");
    expect(run.nodeRuns["agent-3"]?.input?.branches).toMatchObject({
      "branch-0": { status: "succeeded" }, "branch-1": { status: "failed", error: { code: "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID" } }, "branch-2": { status: "succeeded" },
    });
    expect(Object.values(run.childRuns ?? {}).map((child) => child.status).sort()).toEqual(["failed", "succeeded", "succeeded", "succeeded"]);
  } finally { await qa.close(); }
});

it.each([true, false])("审校 approved=%s 仅执行对应分支，汇合后报告正确追溯，未选分支不调用模型", async (approved) => {
  const roles: number[] = [];
  const qa = await createComposedAgentRuntime({ count: 4, respond: (role, input) => {
    roles.push(role); return JSON.stringify({ payload: role === 3 ? input : input.payload, trail: [role] });
  } });
  try {
    const started = await qa.runtime.start({ workflow: conditionalAgentWorkflow(qa.versions), mode: "draft", agentDependencies: qa.versions, inputs: { payload: { approved } }, requestContext: { ownerId: "qa" } });
    const run = await qa.finish(started.id);
    expect(run.status).toBe("succeeded");
    expect(roles).toEqual(approved ? [0, 3] : [0, 1, 3]);
    expect(run.nodeRuns["agent-1"]?.status).toBe(approved ? "skipped" : "succeeded");
    expect(run.nodeRuns.condition?.output?.selected).toBe(String(approved));
    expect(Object.values(run.childRuns ?? {}).every((child) => child.status === "succeeded")).toBe(true);
  } finally { await qa.close(); }
});

it("父取消传播到全部活动并行 Agent，不启动等待分支和报告", async () => {
  const qa = await createComposedAgentRuntime({ count: 4, holdAt: 0 });
  try {
    const started = await qa.runtime.start({ workflow: parallelAgentWorkflow(qa.versions, 2), mode: "draft", agentDependencies: qa.versions, inputs: { payload: { id: "cancel" } }, requestContext: { ownerId: "qa" } });
    await vi.waitFor(() => expect(qa.provider.requests).toHaveLength(2));
    await qa.runtime.cancel({ runId: started.id });
    const run = await qa.finish(started.id);
    expect(run.status).toBe("cancelled");
    expect(qa.provider.requests).toHaveLength(2);
    for (const child of Object.values(run.childRuns ?? {})) {
      expect(child.status).toBe("cancelled");
      expect(await qa.agent.getRun(child.childRunId)).toMatchObject({ status: "cancelled" });
    }
  } finally { await qa.close(); }
}, 15_000);

it.each(["ordered", "by-branch"] as const)("%s 聚合保留稳定分支顺序与不同完成顺序，生产版本可运行及回放", async (strategy) => {
  const qa = await createComposedAgentRuntime({ count: 4, respond: async (role, input) => {
    if (role < 3) await new Promise((resolve) => setTimeout(resolve, (3 - role) * 15));
    return JSON.stringify({ payload: role === 3 ? input : input.payload, trail: [role] });
  } });
  try {
    const draft = parallelAgentWorkflow(qa.versions, 3, strategy);
    const version = { ...draft, workflowId: draft.id, id: `${draft.id}-v1`, version: 1, contentHash: "qa-fixed-content", createdBy: "qa" };
    const started = await qa.runtime.start({ workflow: version, mode: "production", agentDependencies: qa.versions, inputs: { payload: { id: strategy, nested: { empty: [], zero: 0 } } }, requestContext: { ownerId: "qa" } });
    const run = await qa.finish(started.id);
    expect(run.status).toBe("succeeded");
    const result = run.nodeRuns.merge?.output?.result;
    if (strategy === "ordered") expect((result as Array<{ branchId: string }>).map((item) => item.branchId)).toEqual(["branch-0", "branch-1", "branch-2"]);
    else expect(Object.keys(result as object)).toEqual(["branch-0", "branch-1", "branch-2"]);
    const events = [];
    for await (const event of qa.runtime.events({ runId: run.id })) events.push(event);
    const cursor = events[Math.floor(events.length / 2)]!.id;
    const replay = [];
    for await (const event of qa.runtime.events({ runId: run.id, sinceId: cursor })) replay.push(event);
    expect(replay).toEqual(events.filter((event) => event.id > cursor));
    for (const child of Object.values(run.childRuns ?? {})) expect(child.agentVersion?.id).toBe(qa.versions.find((item) => item.agentProfileId === child.parentNodeId)?.id);
  } finally { await qa.close(); }
});

it("并行多个流程同时运行时任务输入与分支结果不串线", async () => {
  const qa = await createComposedAgentRuntime({ count: 4, respond: (role, input) => JSON.stringify({ payload: role === 3 ? input : input.payload, trail: [role] }) });
  try {
    const workflow = parallelAgentWorkflow(qa.versions);
    const runs = await Promise.all(["甲", "乙", "丙"].map(async (id) => qa.finish((await qa.runtime.start({ workflow, mode: "draft", agentDependencies: qa.versions, inputs: { payload: { id } }, requestContext: { ownerId: "qa" } })).id)));
    for (const [index, run] of runs.entries()) {
      expect(run.status).toBe("succeeded");
      const branches = run.nodeRuns["agent-3"]?.input?.branches as Record<string, any>;
      for (const branch of Object.values(branches)) expect(branch.output.result.payload.id).toBe(["甲", "乙", "丙"][index]);
    }
    expect(new Set(runs.flatMap((run) => Object.keys(run.childRuns ?? {}))).size).toBe(12);
  } finally { await qa.close(); }
});

it.each([true, false])("条件流程 approved=%s 的报告失败、恢复及取消均不启动另一条路径", async (approved) => {
  const qa = await createComposedAgentRuntime({ count: 4, failAt: 3 });
  try {
    const workflow = conditionalAgentWorkflow(qa.versions);
    const command = { workflow, mode: "draft" as const, agentDependencies: qa.versions, inputs: { payload: { approved } }, requestContext: { ownerId: "qa" } };
    const failed = await qa.finish((await qa.runtime.start(command)).id);
    expect(failed.status).toBe("failed");
    expect(failed.nodeRuns["agent-1"]?.status).toBe(approved ? "skipped" : "succeeded");
    qa.recover();
    const recovered = await qa.finish((await qa.runtime.start(command)).id);
    expect(recovered.status).toBe("succeeded");
    qa.provider.state.hold = true;
    const offset = qa.provider.requests.length;
    const cancelled = await qa.runtime.start(command);
    await vi.waitFor(() => expect(qa.provider.requests.length).toBeGreaterThan(offset));
    await qa.runtime.cancel({ runId: cancelled.id });
    const stopped = await qa.finish(cancelled.id);
    expect(stopped.status).toBe("cancelled");
    expect(qa.provider.requests.length - offset).toBe(1);
    for (const child of Object.values(stopped.childRuns ?? {})) expect(child.status).toBe("cancelled");
    qa.recover();
    expect((await qa.finish((await qa.runtime.start(command)).id)).status).toBe("succeeded");
  } finally { await qa.close(); }
}, 15_000);

it.each([0, 50, 200])("多路分诊 amount=%s 按首次匹配执行，最后兜底且分支重汇合", async (amount) => {
  const roles: number[] = [];
  const qa = await createComposedAgentRuntime({ count: 4, respond: (role, input) => {
    roles.push(role); return JSON.stringify({ payload: input.payload, trail: [role] });
  } });
  try {
    const workflow = conditionalAgentWorkflow(qa.versions);
    const condition = workflow.nodes.find((node) => node.type === "condition")!;
    if (condition.kind !== "builtin" || condition.type !== "condition") throw new Error("fixture");
    condition.config.mode = "cases";
    condition.config.cases = [{ id: "high", label: "高额", expression: "review.amount >= 100" }, { id: "normal", label: "普通", expression: "review.amount > 0" }, { id: "fallback", label: "兜底", expression: "true" }];
    condition.ports = builtinNodeRegistry.get("condition")!.createPorts(condition.config);
    const other = qa.draft.nodes.find((node) => node.id === "agent-2")!;
    if (other.kind !== "builtin" || other.type !== "agent") throw new Error("fixture");
    other.config.inputBindings = { payload: { kind: "variable", ref: { scope: "workflow-input", inputId: "payload" } } };
    workflow.nodes.push(other);
    workflow.edges = workflow.edges.filter((edge) => edge.source.nodeId !== "condition");
    workflow.edges.push(collaborationEdge("condition", "high", "agent-1"), collaborationEdge("condition", "normal", "agent-2"), collaborationEdge("condition", "fallback", "selected"), collaborationEdge("agent-2", "result", "selected"));
    const run = await qa.finish((await qa.runtime.start({ workflow, mode: "draft", agentDependencies: qa.versions, inputs: { payload: { amount } }, requestContext: { ownerId: "qa" } })).id);
    expect(run.status).toBe("succeeded");
    expect(roles).toEqual(amount >= 100 ? [0, 1, 3] : amount > 0 ? [0, 2, 3] : [0, 3]);
    expect(run.nodeRuns.condition?.output?.selected).toBe(amount >= 100 ? "high" : amount > 0 ? "normal" : "fallback");
  } finally { await qa.close(); }
});

it.each([false, true])("并行后条件判断 partialFailure=%s，完整则报告，部分失败则补偿后报告", async (partialFailure) => {
  const roles: number[] = [];
  const qa = await createComposedAgentRuntime({ count: 5, failAt: partialFailure ? 1 : undefined, respond: (role, input) => {
    roles.push(role); return JSON.stringify({ payload: input.payload, trail: [role] });
  } });
  try {
    const workflow = parallelAgentWorkflow(qa.versions);
    const condition = collaborationNode("condition", "decision", {
      ...builtinNodeRegistry.get("condition")!.createDefaultConfig(), expression: 'branches["branch-1"].status === "succeeded"',
      inputBindings: { branches: resultBinding("merge") },
    });
    const correction = qa.draft.nodes.find((node) => node.id === "agent-4")!;
    if (correction.kind !== "builtin" || correction.type !== "agent") throw new Error("fixture");
    correction.config.inputBindings = { payload: { kind: "variable", ref: { scope: "workflow-input", inputId: "payload" } }, branches: resultBinding("merge") };
    workflow.nodes.push(condition, correction);
    workflow.edges = workflow.edges.filter((edge) => edge.source.nodeId !== "merge");
    workflow.edges.push(collaborationEdge("merge", "result", "decision"), collaborationEdge("decision", "true", "agent-3"), collaborationEdge("decision", "false", "agent-4"), collaborationEdge("agent-4", "result", "agent-3"));
    const run = await qa.finish((await qa.runtime.start({ workflow, mode: "draft", agentDependencies: qa.versions, inputs: { payload: { id: "combined" } }, requestContext: { ownerId: "qa" } })).id);
    expect(run.status).toBe("succeeded");
    expect(run.nodeRuns.decision?.output?.selected).toBe(String(!partialFailure));
    expect(roles.includes(4)).toBe(partialFailure);
    expect(roles.at(-1)).toBe(3);
    expect(run.nodeRuns["agent-4"]?.status).toBe(partialFailure ? "succeeded" : "skipped");
  } finally { await qa.close(); }
});

it("并行重试保留两次 child 终态且节点展示最新成功尝试", async () => {
  const qa = await createComposedAgentRuntime({ count: 4, failFirstAt: 1 });
  try {
    const workflow = parallelAgentWorkflow(qa.versions);
    const node = workflow.nodes.find((item) => item.id === "agent-1")!;
    node.execution = { maxAttempts: 2, retryBackoffMs: 0, idempotent: true };
    const run = await qa.finish((await qa.runtime.start({ workflow, mode: "draft", agentDependencies: qa.versions, inputs: { payload: {} }, requestContext: { ownerId: "qa" } })).id);
    expect(run.status).toBe("succeeded");
    expect(run.nodeRuns["agent-1"]).toMatchObject({ status: "succeeded", attempt: 2 });
    expect(run.nodeRuns["agent-1"]?.error).toBeUndefined();
    const children = Object.values(run.childRuns ?? {}).filter((child) => child.parentNodeId === "agent-1");
    expect(children.map((child) => child.status).sort()).toEqual(["failed", "succeeded"]);
  } finally { await qa.close(); }
});

it.each([true, false])("条件分支包含并行子流程 enabled=%s，仅调度所选路径", async (enabled) => {
  const roles: number[] = [];
  const qa = await createComposedAgentRuntime({ count: 4, respond: (role, input) => {
    roles.push(role); return JSON.stringify({ payload: input.payload, trail: [role] });
  } });
  try {
    const workflow = parallelAgentWorkflow(qa.versions);
    workflow.nodes.push(collaborationNode("condition", "decision", {
      ...builtinNodeRegistry.get("condition")!.createDefaultConfig(), expression: "payload.enabled === true",
      inputBindings: { payload: { kind: "variable", ref: { scope: "workflow-input", inputId: "payload" } } },
    }));
    workflow.edges = workflow.edges.filter((edge) => edge.source.nodeId !== "start");
    workflow.edges.push(collaborationEdge("start", "out", "decision"), collaborationEdge("decision", "true", "parallel"), collaborationEdge("decision", "false", "agent-3"));
    const run = await qa.finish((await qa.runtime.start({ workflow, mode: "draft", agentDependencies: qa.versions, inputs: { payload: { enabled } }, requestContext: { ownerId: "qa" } })).id);
    expect(run.status).toBe("succeeded");
    expect([...roles].sort()).toEqual(enabled ? [0, 1, 2, 3] : [3]);
    expect(run.nodeRuns.parallel?.status).toBe(enabled ? "succeeded" : "skipped");
    expect(Object.values(run.childRuns ?? {})).toHaveLength(enabled ? 4 : 1);
  } finally { await qa.close(); }
});
