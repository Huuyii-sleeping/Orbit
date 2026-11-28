import { afterEach, expect, it, vi } from "vitest";
import type { WorkflowRunSnapshot, WorkflowDraft } from "@orbit/workflow-core";
import { useSopRun } from "./use-sop-run";
const harness = vi.hoisted(() => ({
  values: [] as unknown[], refs: [] as any[], effects: [] as Array<() => unknown>, cursor: 0, refCursor: 0,
  api: { fetchSopVersions: vi.fn(), fetchWorkflowRuns: vi.fn(), startWorkflowRun: vi.fn(), resumeWorkflowRun: vi.fn(), fetchWorkflowRun: vi.fn(), createWorkflowRunEventStream: vi.fn(), cancelWorkflowRun: vi.fn() },
}));
vi.mock("react", () => ({
  useCallback: (callback: unknown) => callback,
  useState: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.values)) harness.values[index] = initial;
    return [harness.values[index], (next: any) => { harness.values[index] = typeof next === "function" ? next(harness.values[index]) : next; }];
  },
  useRef: (initial: unknown) => harness.refs[harness.refCursor++] ??= { current: initial },
  useEffect: (effect: () => unknown) => { harness.effects.push(effect); },
}));
vi.mock("../../../api/index", () => harness.api);
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });


it("从服务端恢复历史 run，取消后旧查询不能回退状态", async () => {
  vi.useFakeTimers(); harness.values = []; harness.refs = [];
  const running = { id: "run-1", workflowId: "w", mode: "draft", status: "running", createdAt: 1, inputs: {}, nodeRuns: {} } as WorkflowRunSnapshot;
  harness.api.fetchWorkflowRuns.mockResolvedValue([running]);
  harness.api.fetchWorkflowRun.mockResolvedValue(running);
  harness.api.createWorkflowRunEventStream.mockReturnValue({ close: vi.fn() });
  harness.api.cancelWorkflowRun.mockResolvedValue({ ...running, status: "cancelled" });
  const input = { draft: () => ({ id: "w" } as WorkflowDraft), onReset: vi.fn(), onEvent: vi.fn() };
  function render() { harness.cursor = 0; harness.refCursor = 0; harness.effects = []; return useSopRun(input); }
  render(); harness.effects[0]!(); await Promise.resolve(); await Promise.resolve();
  expect(render().history[0]?.id).toBe("run-1");
  await render().selectHistory("run-1");
  expect(render().run?.id).toBe("run-1");
  let resolveQuery!: (run: WorkflowRunSnapshot) => void;
  harness.api.fetchWorkflowRun.mockReturnValue(new Promise((resolve) => { resolveQuery = resolve; }));
  render(); const cleanup = harness.effects[1]!() as () => void;
  try {
    await render().cancel(); resolveQuery(running); await Promise.resolve();
    expect(render().run?.status).toBe("cancelled"); expect(render().phase).toBe("terminal");
  } finally { cleanup(); }
});

it("选择发布版历史时同时读取可重新运行的版本目录", async () => {
  harness.values = []; harness.refs = [];
  const snapshot = { id: "published-run", workflowId: "w", versionId: "v1", mode: "production", status: "succeeded", createdAt: 1, inputs: {}, nodeRuns: {} } as WorkflowRunSnapshot;
  harness.api.fetchWorkflowRun.mockResolvedValue(snapshot);
  harness.api.fetchSopVersions.mockResolvedValue([{ id: "v1", version: 1 }]);
  const input = { draft: () => ({ id: "w" } as WorkflowDraft), onReset: vi.fn(), onEvent: vi.fn() };
  function render() { harness.cursor = 0; harness.refCursor = 0; harness.effects = []; return useSopRun(input); }
  await render().selectHistory("published-run");
  expect(render().versions).toEqual([{ id: "v1", version: 1 }]);
  expect(render().mode).toBe("production");
});

it("终态历史查询不截断 SSE 回放，旧节点状态只进入日志", async () => {
  vi.useFakeTimers(); harness.values = []; harness.refs = [];
  const snapshot = { id: "done", workflowId: "w", mode: "draft", status: "succeeded", createdAt: 1, inputs: {}, nodeRuns: { a: { nodeId: "a", status: "succeeded", attempt: 1 } } } as WorkflowRunSnapshot;
  harness.api.fetchWorkflowRun.mockResolvedValue(snapshot);
  const close = vi.fn(); harness.api.createWorkflowRunEventStream.mockReturnValue({ close });
  const input = { draft: () => ({ id: "w" } as WorkflowDraft), onReset: vi.fn(), onEvent: vi.fn() };
  function render() { harness.cursor = 0; harness.refCursor = 0; harness.effects = []; return useSopRun(input); }
  await render().selectHistory("done");
  render(); const cleanup = harness.effects[1]!() as () => void;
  try {
    await Promise.resolve(); await Promise.resolve();
    expect(close).not.toHaveBeenCalled();
    harness.api.createWorkflowRunEventStream.mock.calls.at(-1)![0].onEvent({ id: 1, runId: "done", at: 1, type: "node.status", nodeId: "a", status: "running", attempt: 1 });
    expect(render().run?.nodeRuns.a?.status).toBe("succeeded");
    expect(render().events).toHaveLength(1);
    expect(input.onEvent).not.toHaveBeenCalled();
    harness.api.createWorkflowRunEventStream.mock.calls.at(-1)![0].onEvent({ id: 2, runId: "done", at: 2, type: "node.status", nodeId: "a", status: "succeeded", attempt: 1 });
    expect(input.onEvent).toHaveBeenCalledWith(expect.objectContaining({ status: "succeeded" }));
  } finally { cleanup(); }
});
