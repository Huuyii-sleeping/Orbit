import type { Edge, Node } from "@xyflow/react";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import type { SopFlowData, SopFlowEdgeData } from "../editor/sop-flow-adapter";

/** 将权威节点投影叠加到只读运行画布，容器分支实例不会覆盖父节点。 */
export function projectRunCanvas(nodes: Node<SopFlowData>[], edges: Edge<SopFlowEdgeData>[], run: WorkflowRunSnapshot) {
  return {
    nodes: nodes.map((node) => ({ ...node, data: { ...node.data,
      runStatus: run.nodeRuns[node.id]?.status, runAttempt: run.nodeRuns[node.id]?.attempt,
    } })),
    edges: edges.map((edge) => {
      const selected = run.nodeRuns[edge.source]?.output?.selected;
      const excluded = typeof selected === "string" && edge.sourceHandle !== selected;
      const status = run.nodeRuns[edge.target]?.status;
      return { ...edge, data: { status: edge.data?.status ?? "valid", ...edge.data,
        runtimeExcluded: excluded,
        runtimeActive: !excluded && (status === "running" || status === "waiting"),
        runtimeTraversed: !excluded && (status === "succeeded" || status === "failed" || status === "cancelled"),
      } };
    }),
  };
}
