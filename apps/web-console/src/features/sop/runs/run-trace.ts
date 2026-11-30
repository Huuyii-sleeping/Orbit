import type { WorkflowDraft, WorkflowExecutionEventIdentity, WorkflowNode, WorkflowNodeRunSnapshot, WorkflowRunSnapshot, WorkflowRuntimeEvent } from "@orbit/workflow-core";

/** 一次节点实例和尝试对应的独立 Trace，日志不跨实例或尝试拼接。 */
export type RunTrace = WorkflowNodeRunSnapshot & WorkflowExecutionEventIdentity & {
  key: string;
  label: string;
  events: WorkflowRuntimeEvent[];
  agentVersion?: NonNullable<WorkflowRunSnapshot["childRuns"]>[string]["agentVersion"];
};

/** 从权威投影及事件回放补齐尝试历史，优先保留 Runtime 的最终结果。 */
export function selectRunTraces(run: WorkflowRunSnapshot, events: WorkflowRuntimeEvent[], definition: Pick<WorkflowDraft, "nodes">) {
  const labels = new Map<string, string>();
  function visit(nodes: WorkflowNode[]) {
    for (const node of nodes) {
      labels.set(node.id, node.label);
      if (node.kind === "builtin" && (node.type === "iteration" || node.type === "loop")) visit(node.config.body.nodes);
    }
  }
  visit(definition.nodes);
  const keyFor = (nodeId: string, instanceId: string | undefined, attempt: number) => JSON.stringify([nodeId, instanceId ?? null, attempt]);
  const traces = new Map<string, RunTrace>();
  const active = new Map<string, number>();
  const ordered = [...events].sort((a, b) => a.id - b.id);
  // emitInput 先于相同 child 的 running 事件到达，预读身份避免输入落到前次尝试。
  const childAttempts = new Map(ordered.flatMap((event) => event.type === "node.status" && event.childRunId ? [[event.childRunId, event.attempt] as const] : []));
  for (const event of ordered) {
    if (!("nodeId" in event) || event.type === "run.waiting") continue;
    const identity = JSON.stringify([event.nodeId, event.instanceId ?? null]);
    const attempt = event.type === "node.status" ? event.attempt : (event.childRunId ? childAttempts.get(event.childRunId) : undefined) ?? active.get(identity) ?? 1;
    active.set(identity, attempt);
    const key = keyFor(event.nodeId, event.instanceId, attempt);
    const current = traces.get(key) ?? { key, nodeId: event.nodeId, label: "", status: "pending", attempt, events: [] };
    const next: RunTrace = { ...current, instanceId: event.instanceId, containerId: event.containerId,
      iterationIndex: event.iterationIndex, executionPath: event.executionPath,
      childRunId: event.childRunId ?? current.childRunId, events: [...current.events, event] };
    if (event.type === "node.status") {
      next.status = event.status; next.error = event.error;
      if (event.status === "running") next.startedAt ??= event.at;
      if (["succeeded", "failed", "cancelled", "skipped"].includes(event.status)) next.finishedAt = event.at;
    } else if (event.type === "node.input") { next.input = event.input; next.agentVersion = event.agentVersion; }
    else if (event.type === "node.output") next.output = { ...next.output, ...event.output };
    traces.set(key, next);
  }
  const instancedNodes = new Set(Object.values(run.nodeInstances ?? {}).filter((item) => item.containerId !== item.nodeId).map((item) => item.nodeId));
  for (const node of [...Object.values(run.nodeRuns).filter((item) => !instancedNodes.has(item.nodeId)), ...Object.values(run.nodeInstances ?? {})]) {
    const instance = "instanceId" in node && typeof node.instanceId === "string" ? node.instanceId : undefined;
    const key = keyFor(node.nodeId, instance, node.attempt);
    const previous = traces.get(key);
    traces.set(key, { ...previous, ...node, key, label: "", events: previous?.events ?? [] });
  }
  return [...traces.values()].filter((trace) => trace.instanceId || !instancedNodes.has(trace.nodeId)).map((trace) => {
    const child = trace.childRunId ? run.childRuns?.[trace.childRunId] : undefined;
    const unambiguousChild = Object.values(run.childRuns ?? {}).filter((item) => item.parentNodeId === trace.nodeId);
    const agentVersion = trace.agentVersion ?? child?.agentVersion
      ?? (!trace.instanceId && unambiguousChild.length === 1 ? unambiguousChild[0].agentVersion : undefined);
    return { ...trace, agentVersion,
      durationMs: trace.durationMs ?? (trace.startedAt !== undefined && trace.finishedAt !== undefined ? trace.finishedAt - trace.startedAt : undefined),
      label: [labels.get(trace.nodeId) ?? trace.nodeId,
        trace.iterationIndex === undefined ? undefined : `第 ${trace.iterationIndex + 1} 项`,
        trace.instanceId, `attempt ${trace.attempt}`].filter(Boolean).join(" · "),
    };
  });
}
