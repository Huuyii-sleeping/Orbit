import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { SopRunPanel } from "./SopRunPanel";

it("历史节点不在当前画布时仍显示失败节点、固定版本、实际输入和诊断", () => {
  const run: WorkflowRunSnapshot = {
    id: "r", workflowId: "w", mode: "draft", status: "failed", createdAt: 1, inputs: {},
    nodeRuns: { review: { nodeId: "review", status: "failed", attempt: 1, input: { translation: "译文" }, durationMs: 100, error: { code: "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID", message: "invalid", details: { field: "approved" } } } },
    childRuns: { child: { childRunId: "child", parentNodeId: "review", status: "failed", agentVersion: { id: "v1", agentProfileId: "a", version: 1, contentHash: "hash" } } },
  };
  const markup = renderToStaticMarkup(<SopRunPanel
    open mode="draft" phase="terminal" draft={{ schemaVersion: 2, id: "w", name: "QA", summary: "", revision: 0, createdAt: 1, updatedAt: 1, nodes: [], edges: [] }}
    selectedNode={null} run={run} events={[{ id: 1, runId: "r", at: 2, type: "node.output", nodeId: "review", delta: '{"wrong":true}', output: {} }]}
    versions={[]} history={[run]} message="" decisionPending={false}
    onSelectHistory={vi.fn()} onStart={vi.fn()} onCancel={vi.fn()} onResume={vi.fn()} onClose={vi.fn()}
  />);
  expect(markup).toContain("Agent 固定版本");
  expect(markup).toContain("译文");
  expect(markup).toContain("100 ms");
  expect(markup).toContain("输出格式");
  expect(markup).toContain("模型原始响应");
  expect(markup).toContain("字段与运行诊断");
  expect(markup).toContain("approved");
  expect(markup).toContain("wrong");
});
