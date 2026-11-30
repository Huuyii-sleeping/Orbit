import { expect, it } from "vitest";
import type { WorkflowDraft, WorkflowRunSnapshot, WorkflowRuntimeEvent } from "@orbit/workflow-core";
import { selectRunTraces } from "./run-trace";
const definition: WorkflowDraft = { schemaVersion: 2, id: "w", name: "test", summary: "", revision: 1, createdAt: 1, updatedAt: 1, nodes: [], edges: [] };

it("按实例、尝试拆分日志、原始输出和 child 版本", () => {
  const run: WorkflowRunSnapshot = { id: "r", workflowId: "w", mode: "draft", status: "failed", createdAt: 1, inputs: {}, nodeRuns: {}, nodeInstances: {
    one: { nodeId: "a", instanceId: "one", status: "succeeded", attempt: 2, childRunId: "c2", input: { text: "second" } },
    two: { nodeId: "a", instanceId: "two", status: "failed", attempt: 1, childRunId: "c3", error: { code: "FAIL", message: "other item" } },
  }, childRuns: { c2: { childRunId: "c2", parentNodeId: "a", status: "succeeded", agentVersion: { id: "v", agentProfileId: "p", version: 1, contentHash: "hash" } } } };
  const events: WorkflowRuntimeEvent[] = [
    { id: 1, runId: "r", at: 1, type: "node.status", nodeId: "a", instanceId: "one", attempt: 1, status: "running" },
    { id: 2, runId: "r", at: 2, type: "node.output", nodeId: "a", instanceId: "one", delta: "FIRST", output: {} },
    { id: 3, runId: "r", at: 3, type: "node.status", nodeId: "a", instanceId: "one", attempt: 1, status: "failed" },
    { id: 4, runId: "r", at: 4, type: "node.status", nodeId: "a", instanceId: "one", attempt: 2, status: "running" },
    { id: 5, runId: "r", at: 5, type: "node.output", nodeId: "a", instanceId: "one", delta: "SECOND", output: {} },
    { id: 6, runId: "r", at: 6, type: "node.log", nodeId: "a", instanceId: "two", level: "error", message: "OTHER" },
  ];
  const traces = selectRunTraces(run, events, definition);
  const first = traces.find((t) => t.instanceId === "one" && t.attempt === 1)!;
  const second = traces.find((t) => t.instanceId === "one" && t.attempt === 2)!;
  expect(first.events.map((e) => e.id)).toEqual([1, 2, 3]);
  expect(first.agentVersion).toBeUndefined();
  expect(second.events.map((e) => e.id)).toEqual([4, 5]);
  expect(second.agentVersion?.id).toBe("v");
  expect(second.input).toEqual({ text: "second" });
  expect(traces.find((t) => t.instanceId === "two")?.events.map((e) => e.id)).toEqual([6]);
});


it("Agent 输入先于 running 状态到达时，仍绑定正确的重试 child", () => {
  const run: WorkflowRunSnapshot = { id: "r", workflowId: "w", mode: "draft", status: "succeeded", createdAt: 1, inputs: {}, nodeRuns: { a: { nodeId: "a", attempt: 2, status: "succeeded" } } };
  const events: WorkflowRuntimeEvent[] = [
    { id: 1, runId: "r", at: 1, type: "node.status", nodeId: "a", attempt: 1, status: "failed", childRunId: "c1" },
    { id: 2, runId: "r", at: 2, type: "node.input", nodeId: "a", childRunId: "c2", input: { text: "重试输入" }, agentVersion: { id: "v2", agentProfileId: "p", version: 2, contentHash: "hash2" } },
    { id: 3, runId: "r", at: 3, type: "node.status", nodeId: "a", childRunId: "c2", attempt: 2, status: "running" },
  ];
  const traces = selectRunTraces(run, events, definition);
  expect(traces.find((trace) => trace.attempt === 1)?.input).toBeUndefined();
  expect(traces.find((trace) => trace.attempt === 2)?.input).toEqual({ text: "重试输入" });
  expect(traces.find((trace) => trace.attempt === 2)?.agentVersion?.id).toBe("v2");
});
