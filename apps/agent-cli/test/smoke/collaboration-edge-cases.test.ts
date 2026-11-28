import { expect, it, vi } from "vitest";
import { builtinNodeRegistry } from "@orbit/workflow-core";
import { createComposedAgentRuntime } from "../fixtures/composed-agent-runtime.js";
import { collaborationEdge, collaborationNode, parallelAgentWorkflow, conditionalAgentWorkflow } from "../fixtures/collaboration-workflows.js";

it.each([1, 2])("Iteration 内重复执行并行 Agent（外层并发 %s），每个元素的 child 身份与内容独立", async (concurrency) => {
  const qa = await createComposedAgentRuntime({ count: 4, respond: (role, input) => JSON.stringify({ payload: role === 3 ? input : input.payload, trail: [role] }) });
  try {
    const parallel = parallelAgentWorkflow(qa.versions);
    const body = parallel.nodes.filter((node) => !["start", "end"].includes(node.id));
    for (const node of body) {
      if (node.kind === "builtin" && node.type === "agent") {
        node.config.inputBindings.payload = { kind: "variable", ref: { scope: "loop", containerNodeId: "items", key: "item" } };
      }
    }
    const config = builtinNodeRegistry.get("iteration")!.createDefaultConfig();
    config.items = { kind: "literal", value: [{ id: "A", zero: 0 }, { id: "B", flag: false }] };
    config.maxConcurrency = concurrency;
    config.maxItems = 2;
    config.body.nodes = [collaborationNode("variable", "seed", { assignments: [{ key: "item", value: { kind: "variable", ref: { scope: "loop", containerNodeId: "items", key: "item" } } }] }), ...body];
    config.body.edges = [collaborationEdge("seed", "item", "parallel"), ...parallel.edges.filter((edge) => edge.source.nodeId !== "start" && edge.target.nodeId !== "end")];
    config.body.outputs = [{ id: "report", name: "报告", dataType: "object", value: { scope: "node-output", nodeId: "agent-3", portId: "result" } }];
    const workflow = { ...parallel, id: `iteration-parallel-${concurrency}`, nodes: [
      collaborationNode("start", "start", { inputs: [] }), collaborationNode("iteration", "items", config),
      collaborationNode("end", "end", { outputs: [{ id: "results", name: "结果", value: { scope: "node-output", nodeId: "items", portId: "results" } }] }),
    ], edges: [collaborationEdge("start", "out", "items", "items"), collaborationEdge("items", "results", "end")] };
    const startedAt = Date.now();
    // 两层原生 foreach 的快照与事件开销单独观测；数据正确性与请求数断言保留。
    const run = await qa.finish((await qa.runtime.start({ workflow, mode: "draft", agentDependencies: qa.versions, requestContext: { ownerId: "qa" } })).id, 30_000);
    console.log(`NESTED_PARALLEL_QA concurrency=${concurrency} duration_ms=${Date.now() - startedAt} requests=${qa.provider.requests.length}`);
    expect(run.status).toBe("succeeded");
    expect(Object.keys(run.childRuns ?? {})).toHaveLength(8);
    expect(qa.provider.requests).toHaveLength(8);
    const reports = qa.provider.requests.filter((request) => JSON.stringify(request.body.messages).includes("MATRIX_ROLE=3")).map((request) => JSON.parse(request.body.messages.filter((message: any) => message.role === "user").at(-1).content));
    expect(reports.map((input) => input.payload.id).sort()).toEqual(["A", "B"]);
    for (const report of reports) for (const branch of Object.values(report.branches) as any[]) expect(branch.output.result.payload).toEqual(report.payload);
    expect(Object.values(run.childRuns ?? {}).every((child) => child.status === "succeeded")).toBe(true);
  } finally { await qa.close(); }
}, 40_000);

it.each(["false", "review.missing.deep > 0", "review.approved ==="])("条件错误表达式 %s 明确失败且后继 Agent 无调用", async (expression) => {
  const qa = await createComposedAgentRuntime({ count: 4 });
  try {
    const workflow = conditionalAgentWorkflow(qa.versions);
    const node = workflow.nodes.find((item) => item.type === "condition")!;
    if (node.kind !== "builtin" || node.type !== "condition") throw new Error("fixture");
    node.config.mode = "cases";
    node.config.cases = [{ id: "only", label: "唯一分支", expression }];
    node.ports = builtinNodeRegistry.get("condition")!.createPorts(node.config);
    workflow.edges = workflow.edges.filter((edge) => edge.source.nodeId !== "condition");
    workflow.edges.push(collaborationEdge("condition", "only", "agent-1"));
    const run = await qa.finish((await qa.runtime.start({ workflow, mode: "draft", agentDependencies: qa.versions, inputs: { payload: { approved: true } }, requestContext: { ownerId: "qa" } })).id);
    expect(run.status).toBe("failed");
    expect(run.nodeRuns.condition?.status).toBe("failed");
    expect(qa.provider.requests).toHaveLength(1);
    expect(run.nodeRuns["agent-1"]?.status).toBe("skipped");
    expect(run.nodeRuns["agent-3"]?.status).toBe("skipped");
  } finally { await qa.close(); }
});

it("全部并行分支失败仍给报告完整错误集合，不把任一失败伪装成成功", async () => {
  const qa = await createComposedAgentRuntime({ count: 4, respond: (role, input) => role < 3 ? '{"wrong":true}' : JSON.stringify({ payload: input, trail: [role] }) });
  try {
    const run = await qa.finish((await qa.runtime.start({ workflow: parallelAgentWorkflow(qa.versions), mode: "draft", agentDependencies: qa.versions, inputs: { payload: {} }, requestContext: { ownerId: "qa" } })).id);
    expect(run.status).toBe("succeeded");
    const branches = run.nodeRuns["agent-3"]?.input?.branches as Record<string, any>;
    expect(Object.keys(branches)).toHaveLength(3);
    expect(Object.values(branches).every((branch) => branch.status === "failed" && branch.error.code === "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID")).toBe(true);
    expect([0, 1, 2].map((index) => run.nodeRuns[`agent-${index}`]?.status)).toEqual(["failed", "failed", "failed"]);
    expect(Object.values(run.childRuns ?? {}).map((child) => child.status).sort()).toEqual(["failed", "failed", "failed", "succeeded"]);
  } finally { await qa.close(); }
});

it.each([true, false])("并行分支内的条件 approved=%s，可直接汇合或先修订再汇合", async (approved) => {
  const roles: number[] = [];
  const qa = await createComposedAgentRuntime({ count: 4, respond: (role, input) => {
    roles.push(role); return JSON.stringify({ payload: role === 3 ? input : input.payload, trail: [role] });
  } });
  try {
    const workflow = parallelAgentWorkflow(qa.versions);
    const parallel = workflow.nodes.find((node) => node.type === "parallel")!;
    if (parallel.kind !== "builtin" || parallel.type !== "parallel") throw new Error("fixture");
    parallel.config.branches = parallel.config.branches.filter((branch) => branch.id !== "branch-1");
    parallel.ports = builtinNodeRegistry.get("parallel")!.createPorts(parallel.config);
    workflow.nodes.push(collaborationNode("condition", "branch-decision", {
      ...builtinNodeRegistry.get("condition")!.createDefaultConfig(), expression: "payload.approved === true",
      inputBindings: { payload: { kind: "variable", ref: { scope: "node-output", nodeId: "agent-0", portId: "result", path: ["payload"] } } },
    }));
    workflow.edges = workflow.edges.filter((edge) => !(edge.source.nodeId === "parallel" && edge.target.nodeId === "agent-1") && edge.source.nodeId !== "agent-0");
    workflow.edges.push(collaborationEdge("agent-0", "result", "branch-decision"), collaborationEdge("branch-decision", "true", "merge", "branches"), collaborationEdge("branch-decision", "false", "agent-1"));
    const run = await qa.finish((await qa.runtime.start({ workflow, mode: "draft", agentDependencies: qa.versions, inputs: { payload: { approved } }, requestContext: { ownerId: "qa" } })).id);
    expect(run.status).toBe("succeeded");
    expect(roles.includes(1)).toBe(!approved);
    expect(roles.at(-1)).toBe(3);
    expect(run.nodeRuns["agent-3"]?.input?.branches).toMatchObject({ "branch-0": { status: "succeeded", output: approved ? { selected: "true", value: true } : { result: { payload: { approved: false }, trail: [1] } } }, "branch-2": { status: "succeeded" } });
  } finally { await qa.close(); }
});

it("并行分支超时会取消对应 child，其他分支和汇总继续完成", async () => {
  const qa = await createComposedAgentRuntime({ count: 4, respond: async (role, input) => {
    if (role === 0) await new Promise((resolve) => setTimeout(resolve, 300));
    return JSON.stringify({ payload: role === 3 ? input : input.payload, trail: [role] });
  } });
  try {
    const workflow = parallelAgentWorkflow(qa.versions);
    workflow.nodes.find((node) => node.id === "agent-0")!.execution = { timeoutMs: 100, maxAttempts: 1, idempotent: true };
    const run = await qa.finish((await qa.runtime.start({ workflow, mode: "draft", agentDependencies: qa.versions, inputs: { payload: { id: "timeout" } }, requestContext: { ownerId: "qa" } })).id);
    expect(run.status).toBe("succeeded");
    expect(run.nodeRuns["agent-0"]).toMatchObject({ status: "failed", error: { code: "WORKFLOW_NODE_TIMEOUT" } });
    expect(run.nodeRuns["agent-3"]?.input?.branches).toMatchObject({ "branch-0": { status: "failed", error: { code: "WORKFLOW_NODE_TIMEOUT" } }, "branch-1": { status: "succeeded" }, "branch-2": { status: "succeeded" } });
    const child = Object.values(run.childRuns ?? {}).find((item) => item.parentNodeId === "agent-0")!;
    expect(await qa.agent.getRun(child.childRunId)).toMatchObject({ status: "cancelled" });
  } finally { await qa.close(); }
});

it("Loop 连续两次执行并行时，循环坐标隔离分支 child 与实际输入", async () => {
  const qa = await createComposedAgentRuntime({ count: 4, respond: (role, input) => JSON.stringify({ payload: { ...input.payload, iteration: input.iteration }, trail: [role] }) });
  try {
    const source = parallelAgentWorkflow(qa.versions);
    const config = builtinNodeRegistry.get("loop")!.createDefaultConfig();
    config.condition = "iteration < 2";
    config.maxIterations = 2;
    config.body.nodes = source.nodes.filter((node) => !["start", "end"].includes(node.id));
    for (const node of config.body.nodes) if (node.kind === "builtin" && node.type === "agent") {
      node.config.inputBindings.payload = { kind: "literal", value: { source: "loop" } };
      node.config.inputBindings.iteration = { kind: "variable", ref: { scope: "loop", containerNodeId: "cycle", key: "iteration" } };
    }
    config.body.nodes.unshift(collaborationNode("variable", "seed", { assignments: [] }));
    config.body.edges = [collaborationEdge("seed", "result", "parallel"), ...source.edges.filter((edge) => edge.source.nodeId !== "start" && edge.target.nodeId !== "end")];
    config.body.outputs = [{ id: "report", name: "报告", dataType: "object", value: { scope: "node-output", nodeId: "agent-3", portId: "result" } }];
    const workflow = { ...source, id: "loop-parallel", nodes: [
      collaborationNode("start", "start", { inputs: [] }), collaborationNode("loop", "cycle", config),
      collaborationNode("end", "end", { outputs: [] }),
    ], edges: [collaborationEdge("start", "out", "cycle"), collaborationEdge("cycle", "output:report", "end")] };
    const run = await qa.finish((await qa.runtime.start({ workflow, mode: "draft", agentDependencies: qa.versions, requestContext: { ownerId: "qa" } })).id);
    expect(run.status).toBe("succeeded");
    expect(Object.keys(run.childRuns ?? {})).toHaveLength(8);
    expect(qa.provider.requests).toHaveLength(8);
    for (const role of [0, 1, 2, 3]) {
      const inputs = qa.provider.requests.filter((request) => JSON.stringify(request.body.messages).includes(`MATRIX_ROLE=${role}`)).map((request) => JSON.parse(request.body.messages.filter((message: any) => message.role === "user").at(-1).content));
      expect(inputs.map((input) => input.iteration)).toEqual([0, 1]);
    }
  } finally { await qa.close(); }
}, 15_000);

it("一个分支已完成、另一个仍执行时，并行父节点保持 running，内部调度帧不写入产品输出", async () => {
  let release!: () => void;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  const qa = await createComposedAgentRuntime({ count: 4, respond: async (role, input) => {
    if (role === 1) await slow;
    return JSON.stringify({ payload: input.payload, trail: [role] });
  } });
  try {
    const started = await qa.runtime.start({ workflow: parallelAgentWorkflow(qa.versions), mode: "draft", agentDependencies: qa.versions, inputs: { payload: {} }, requestContext: { ownerId: "qa" } });
    await vi.waitFor(async () => {
      const run = await qa.runtime.get(started.id);
      expect(Object.values(run?.nodeInstances ?? {}).some((item) => item.nodeId === "parallel" && item.status === "succeeded")).toBe(true);
    }, { timeout: 5_000 });
    const active = (await qa.runtime.get(started.id))!;
    expect(active.status).toBe("running");
    expect(active.nodeRuns.parallel?.status).toBe("running");
    expect(active.nodeRuns.parallel?.output).toBeUndefined();
    release();
    const completed = await qa.finish(started.id);
    expect(completed.status).toBe("succeeded");
    expect(completed.nodeRuns.parallel?.status).toBe("succeeded");
  } finally { release(); await qa.close(); }
}, 15_000);
