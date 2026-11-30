import { expect, it } from "vitest";
import { applyWorkflowRuntimeEventToSnapshot, migrateSopDraftV1, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { toFlowEdges, toFlowNodes } from "../editor/sop-flow-adapter";
import { projectRunCanvas } from "./canvas-state";

it("分支实例成功不会把仍在运行的父并行节点染成成功", () => {
  const draft = migrateSopDraftV1({ id: "w", name: "test", updatedAt: 1, nodes: [{ id: "parallel", type: "parallel", label: "并行", position: { x: 0, y: 0 } }], edges: [] });
  const run: WorkflowRunSnapshot = { id: "r", workflowId: "w", mode: "draft", status: "running", createdAt: 1, inputs: {}, nodeRuns: { parallel: { nodeId: "parallel", status: "running", attempt: 1 } } };
  const next = applyWorkflowRuntimeEventToSnapshot(run, { id: 1, runId: "r", at: 2, type: "node.status", nodeId: "parallel", containerId: "parallel", instanceId: "fast", status: "succeeded", attempt: 1 });
  expect(projectRunCanvas(toFlowNodes(draft), toFlowEdges(draft), next).nodes[0].data.runStatus).toBe("running");
});

it("画布使用运行定义中的条件和活动出口，编辑草稿不参与投影", () => {
  const draft = migrateSopDraftV1({ id: "w", name: "test", updatedAt: 1, nodes: [{ id: "condition", type: "condition", label: "原条件", position: { x: 0, y: 0 }, config: { expression: "approved" } }, { id: "end", type: "end", label: "结束", position: { x: 1, y: 1 } }], edges: [{ id: "e", source: "condition", target: "end" }] });
  const run: WorkflowRunSnapshot = { id: "r", workflowId: "w", mode: "production", status: "succeeded", createdAt: 1, inputs: {}, nodeRuns: { condition: { nodeId: "condition", status: "succeeded", attempt: 1, output: { selected: "other" } }, end: { nodeId: "end", status: "succeeded", attempt: 1 } } };
  const projected = projectRunCanvas(toFlowNodes(draft), toFlowEdges(draft), run);
  expect(projected.nodes[0].data.node).toEqual(draft.nodes[0]);
  expect(projected.edges[0].data).toMatchObject({ runtimeExcluded: true, runtimeTraversed: false });
});
