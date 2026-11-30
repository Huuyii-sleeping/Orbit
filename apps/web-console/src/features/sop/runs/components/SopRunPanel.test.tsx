import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { migrateSopDraftV1, type WorkflowRunSnapshot } from "@orbit/workflow-core";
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


it("循环失败实例有独立 Trace 入口，不会被最后成功实例遮盖", () => {
  const run: WorkflowRunSnapshot = {
    id: "multi", workflowId: "w", mode: "draft", status: "failed", createdAt: 1, inputs: {},
    nodeRuns: { review: { nodeId: "review", status: "succeeded", attempt: 1, output: { text: "second" } } },
    nodeInstances: {
      "review::first": { nodeId: "review", instanceId: "first", iterationIndex: 0, status: "failed", attempt: 1, error: { code: "FIRST_FAILED", message: "第一项失败" } },
      "review::second": { nodeId: "review", instanceId: "second", iterationIndex: 1, status: "succeeded", attempt: 1, output: { text: "second" } },
    },
  };
  const markup = renderToStaticMarkup(<SopRunPanel
    open mode="draft" phase="terminal" draft={{ schemaVersion: 2, id: "w", name: "QA", summary: "", revision: 0, createdAt: 1, updatedAt: 1, nodes: [], edges: [] }}
    selectedNode={null} run={run} events={[]} versions={[]} history={[run]} message="" decisionPending={false}
    onSelectHistory={vi.fn()} onStart={vi.fn()} onCancel={vi.fn()} onResume={vi.fn()} onClose={vi.fn()}
  />);
  expect(markup).toContain("第一项失败");
  expect(markup).toContain("first");
  expect(markup).toContain("second");
});


it("发布版输入使用发布定义，缺失历史快照时禁止误用当前草稿重跑", () => {
  const draft = migrateSopDraftV1({ id: "w", name: "test", updatedAt: 1, nodes: [{ id: "start", type: "start", label: "开始", position: { x: 0, y: 0 } }], edges: [] });
  const start = draft.nodes[0];
  if (start.kind !== "builtin" || start.type !== "start") throw new Error("fixture");
  start.config.inputs = [{ id: "draftText", name: "当前草稿字段", dataType: "string", required: true }];
  const published = structuredClone(draft);
  const publishedStart = published.nodes[0];
  if (publishedStart.kind !== "builtin" || publishedStart.type !== "start") throw new Error("fixture");
  publishedStart.config.inputs = [{ id: "publishedText", name: "发布版本字段", dataType: "string", required: true }];
  const props = { open: true, mode: "production" as const, phase: "idle" as const, draft, selectedNode: null, run: null, events: [], versions: [], history: [], message: "", decisionPending: false,
    versionId: "v1", onSelectHistory: vi.fn(), onStart: vi.fn(), onCancel: vi.fn(), onResume: vi.fn(), onClose: vi.fn() };
  const markup = renderToStaticMarkup(<SopRunPanel {...props} definition={published} />);
  expect(markup).toContain("发布版本字段");
  expect(markup).not.toContain("当前草稿字段");
  const missing = renderToStaticMarkup(<SopRunPanel {...props} definition={null} />);
  expect(missing).not.toContain("当前草稿字段");
  expect(missing).toMatch(/class="sop-run-start" disabled/);
});
