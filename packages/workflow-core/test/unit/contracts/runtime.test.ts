import { describe, expect, it } from "vitest";
import { builtinNodeRegistry } from "../../../src/registry/builtins.js";
import {
  DEFAULT_WORKFLOW_STAGE_E_CAPABILITIES,
  normalizeWorkflowStageECapabilities,
  requiredWorkflowStageECapabilities,
  applyWorkflowRuntimeEventToSnapshot,
  projectWorkflowRuntimeEvents,
  type WorkflowRunSnapshot,
} from "../../../src/contracts/runtime.js";

const run: WorkflowRunSnapshot = {
  id: "run-1",
  workflowId: "workflow-1",
  mode: "draft",
  status: "running",
  createdAt: 1,
  inputs: {},
  nodeRuns: { agent: { nodeId: "agent", status: "pending", attempt: 0 } },
};

describe("workflow runtime projection", () => {
  it("资源失败清除输出，随后回放历史输出不能重新填充失败快照", () => {
    const current: WorkflowRunSnapshot = { ...run, output: { secret: "large" }, nodeRuns: { agent: { nodeId: "agent", status: "succeeded", attempt: 1, output: { text: "large" } } } };
    const failed = applyWorkflowRuntimeEventToSnapshot(current, { id: 10, runId: run.id, at: 10, type: "run.status", status: "failed", error: { code: "WORKFLOW_OUTPUT_LIMIT_EXCEEDED", message: "budget" } });
    expect(failed.output).toBeUndefined();
    expect(failed.nodeRuns.agent.output).toBeUndefined();
    const replay = projectWorkflowRuntimeEvents(failed, [{ id: 1, runId: run.id, at: 1, type: "node.output", nodeId: "agent", output: { text: "history" } }, { id: 2, runId: run.id, at: 2, type: "run.status", status: "running" }]);
    expect(replay).toEqual(failed);
  });
  it("Subworkflow 内部节点只更新各自状态，不提前完成或重新激活逻辑 child", () => {
    const source = applyWorkflowRuntimeEventToSnapshot(run, {
      id: 1, runId: run.id, at: 1, type: "node.status", nodeId: "nested", containerId: "nested", instanceId: "instance-1", childRunId: "workflow-child", status: "running", attempt: 1,
    });
    const internal = applyWorkflowRuntimeEventToSnapshot(source, {
      id: 2, runId: run.id, at: 2, type: "node.status", nodeId: "child-start", containerId: "nested", instanceId: "instance-1", childRunId: "workflow-child", status: "succeeded", attempt: 1,
    });
    expect(internal.childRuns?.["workflow-child"]?.status).toBe("running");
    const completed = applyWorkflowRuntimeEventToSnapshot(internal, {
      id: 3, runId: run.id, at: 3, type: "node.status", nodeId: "nested", containerId: "nested", instanceId: "instance-1", childRunId: "workflow-child", status: "succeeded", attempt: 1,
    });
    const late = applyWorkflowRuntimeEventToSnapshot(completed, {
      id: 4, runId: run.id, at: 4, type: "node.status", nodeId: "child-end", containerId: "nested", instanceId: "instance-1", childRunId: "workflow-child", status: "running", attempt: 1,
    });
    expect(late.childRuns?.["workflow-child"]).toMatchObject({ parentNodeId: "nested", status: "succeeded" });
    expect(late.nodeRuns["child-end"]?.status).toBe("running");
  });

  it("分支实例完成只更新实例进度，不提前完成整个并行节点", () => {
    const source = { ...run, nodeRuns: { parallel: { nodeId: "parallel", status: "running" as const, attempt: 1 } } };
    const result = applyWorkflowRuntimeEventToSnapshot(source, { id: 1, runId: run.id, at: 1, type: "node.status", nodeId: "parallel", containerId: "parallel", instanceId: "branch-a", status: "succeeded", attempt: 1 });
    expect(result.nodeRuns.parallel?.status).toBe("running");
    expect(result.nodeInstances?.["parallel::branch-a"]?.status).toBe("succeeded");
  });

  it("开放 collect 并行，fail-fast 需要单独能力，容器内同样检查", () => {
    const definition = builtinNodeRegistry.get("parallel")!;
    const config = definition.createDefaultConfig();
    const node = { kind: "builtin" as const, id: "parallel", type: "parallel" as const, version: 1, label: "Parallel", position: { x: 0, y: 0 }, config, ports: definition.createPorts(config) };
    expect(config.failurePolicy).toBe("collect");
    expect(requiredWorkflowStageECapabilities([node])).toEqual(["parallelMerge"]);
    config.failurePolicy = "fail-fast";
    expect(requiredWorkflowStageECapabilities([node])).toEqual(["parallelMerge", "parallelFailFast"]);
    const iteration = builtinNodeRegistry.get("iteration")!;
    const body = iteration.createDefaultConfig();
    body.body.nodes = [node];
    expect(requiredWorkflowStageECapabilities([{ kind: "builtin", id: "iteration", type: "iteration", version: 1, label: "迭代", position: { x: 0, y: 0 }, config: body, ports: iteration.createPorts(body) }])).toEqual(["parallelMerge", "parallelFailFast", "iteration"]);
  });

  it("重试成功清除旧错误，晚到的低 attempt 状态不回退最新结果", () => {
    const failed = applyWorkflowRuntimeEventToSnapshot(run, { id: 1, runId: run.id, at: 1, type: "node.status", nodeId: "agent", status: "failed", attempt: 1, error: { code: "INVALID", message: "invalid" } });
    const retried = applyWorkflowRuntimeEventToSnapshot(failed, { id: 2, runId: run.id, at: 2, type: "node.status", nodeId: "agent", status: "running", attempt: 2 });
    expect(retried.nodeRuns.agent?.error).toBeUndefined();
    const success = applyWorkflowRuntimeEventToSnapshot(retried, { id: 3, runId: run.id, at: 3, type: "node.status", nodeId: "agent", status: "succeeded", attempt: 2 });
    expect(applyWorkflowRuntimeEventToSnapshot(success, { id: 4, runId: run.id, at: 4, type: "node.status", nodeId: "agent", status: "failed", attempt: 1 })).toEqual(success);
  });

  it("并行实例的旧 attempt 不回退成功重试，另一个实例仍从 attempt 1 开始", () => {
    const identity = { nodeId: "agent", instanceId: "branch-a", containerId: "parallel" };
    const success = applyWorkflowRuntimeEventToSnapshot(run, { ...identity, id: 1, runId: run.id, at: 1, type: "node.status", status: "succeeded", attempt: 2 });
    const late = applyWorkflowRuntimeEventToSnapshot(success, { ...identity, id: 2, runId: run.id, at: 2, type: "node.status", status: "failed", attempt: 1 });
    expect(late.nodeRuns.agent).toMatchObject({ status: "succeeded", attempt: 2 });
    expect(late.nodeInstances?.["agent::branch-a"]).toMatchObject({ status: "succeeded", attempt: 2 });
    const other = applyWorkflowRuntimeEventToSnapshot(late, { ...identity, instanceId: "branch-b", id: 3, runId: run.id, at: 3, type: "node.status", status: "running", attempt: 1 });
    expect(other.nodeInstances?.["agent::branch-b"]).toMatchObject({ status: "running", attempt: 1 });
    const iteration = applyWorkflowRuntimeEventToSnapshot(late, { ...identity, iterationIndex: 1, id: 4, runId: run.id, at: 4, type: "node.status", status: "running", attempt: 1 });
    expect(iteration.nodeInstances?.["agent::branch-a"]).toMatchObject({ status: "running", attempt: 1, iterationIndex: 1 });
  });

  it("保留 Agent 实际输入和固定版本，终态后回放仍可补齐追溯信息", () => {
    const agentVersion = { id: "agent-v1", agentProfileId: "a", version: 1, contentHash: "hash", modelId: "model" };
    const result = applyWorkflowRuntimeEventToSnapshot({ ...run, status: "succeeded" }, {
      id: 1, runId: run.id, at: 10, type: "node.input", nodeId: "agent", childRunId: "child", input: { source: "Hello" }, agentVersion,
    });
    expect(result.nodeRuns.agent?.input).toEqual({ source: "Hello" });
    expect(result.childRuns?.child).toMatchObject({ parentNodeId: "agent", agentVersion });
  });
  it.each(["cancelled", "failed", "succeeded"] as const)("%s 终态不会被晚到的运行与等待事件覆盖，输出仍可补齐", (status) => {
    const terminal = { ...run, status, finishedAt: 50 };
    expect(applyWorkflowRuntimeEventToSnapshot(terminal, {
      id: 1, runId: run.id, at: 10, type: "run.status", status: "running",
    })).toEqual(terminal);
    expect(applyWorkflowRuntimeEventToSnapshot(terminal, {
      id: 2, runId: run.id, at: 20, type: "run.waiting", nodeId: "agent", reason: "late event",
    })).toEqual(terminal);
    expect(applyWorkflowRuntimeEventToSnapshot(terminal, {
      id: 3, runId: run.id, at: 40, type: "run.output", output: { text: "result" },
    })).toMatchObject({ status, finishedAt: 50, output: { text: "result" } });
  });

  it("以完整能力矩阵递归映射阶段 E 节点，且只关闭未通过的 fail-fast 并行", () => {
    const iteration = builtinNodeRegistry.get("iteration")!;
    const approval = builtinNodeRegistry.get("human-approval")!;
    const iterationConfig = iteration.createDefaultConfig();
    const approvalConfig = approval.createDefaultConfig();
    iterationConfig.body.nodes = [{
      kind: "builtin",
      id: "approval",
      type: "human-approval",
      version: approval.version,
      label: "审批",
      position: { x: 0, y: 0 },
      config: approvalConfig,
      ports: approval.createPorts(approvalConfig),
    }];
    const nodes = [{
      kind: "builtin" as const,
      id: "iteration",
      type: "iteration" as const,
      version: iteration.version,
      label: "迭代",
      position: { x: 0, y: 0 },
      config: iterationConfig,
      ports: iteration.createPorts(iterationConfig),
    }];

    expect(DEFAULT_WORKFLOW_STAGE_E_CAPABILITIES).toEqual({
      parallelMerge: true,
      parallelFailFast: false,
      iteration: true,
      boundedLoop: true,
      nestedWorkflow: true,
      agentNode: true,
      humanApproval: true,
      restartResume: true,
    });
    expect(requiredWorkflowStageECapabilities(nodes)).toEqual(["iteration", "humanApproval", "restartResume"]);
    expect(normalizeWorkflowStageECapabilities({ iteration: true })).toMatchObject({
      iteration: true,
      parallelMerge: true,
      parallelFailFast: false,
      humanApproval: true,
    });
    expect(normalizeWorkflowStageECapabilities({ iteration: false })).toMatchObject({
      iteration: false,
      parallelMerge: true,
      parallelFailFast: false,
      humanApproval: true,
    });
  });

  it("按 nodeId + instanceId 投影容器实例和 child run", () => {
    const projected = projectWorkflowRuntimeEvents(run, [
      {
        id: 2,
        runId: "run-1",
        at: 20,
        type: "node.output",
        nodeId: "agent",
        instanceId: "iteration-1:item-0",
        containerId: "iteration-1",
        iterationIndex: 0,
        executionPath: ["iteration-1", "agent"],
        childRunId: "child-1",
        output: { text: "done" },
      },
      {
        id: 1,
        runId: "run-1",
        at: 10,
        type: "node.status",
        nodeId: "agent",
        instanceId: "iteration-1:item-0",
        containerId: "iteration-1",
        iterationIndex: 0,
        executionPath: ["iteration-1", "agent"],
        childRunId: "child-1",
        status: "running",
        attempt: 1,
      },
    ]);

    expect(projected.nodeInstances?.["agent::iteration-1:item-0"]).toMatchObject({
      nodeId: "agent",
      instanceId: "iteration-1:item-0",
      iterationIndex: 0,
      status: "running",
      output: { text: "done" },
    });
    expect(projected.childRuns?.["child-1"]).toMatchObject({
      childRunId: "child-1",
      parentNodeId: "agent",
      status: "running",
      output: { text: "done" },
    });
  });

  it("投影脱敏 waiting metadata，并在恢复运行后清除", () => {
    const waiting = applyWorkflowRuntimeEventToSnapshot(run, {
      id: 1,
      runId: "run-1",
      at: 10,
      type: "run.waiting",
      nodeId: "approval",
      reason: "Human approval pending",
      waiting: {
        kind: "approval",
        interruptId: "interrupt-1",
        approvalRequestId: "interrupt-1",
        deadline: 100,
        displayFields: [{ id: "summary", label: "摘要", value: "已脱敏" }],
        decisionSchema: { type: "object", additionalProperties: false },
      },
    });
    expect(waiting.waiting).toEqual({
      nodeId: "approval",
      reason: "Human approval pending",
      waiting: {
        kind: "approval",
        interruptId: "interrupt-1",
        approvalRequestId: "interrupt-1",
        deadline: 100,
        displayFields: [{ id: "summary", label: "摘要", value: "已脱敏" }],
        decisionSchema: { type: "object", additionalProperties: false },
      },
    });
    expect(JSON.stringify(waiting.waiting)).not.toMatch(/token|nativeRunId|snapshot/i);
    expect(applyWorkflowRuntimeEventToSnapshot(waiting, {
      id: 2,
      runId: "run-1",
      at: 20,
      type: "run.status",
      status: "running",
    }).waiting).toBeUndefined();
  });
});
