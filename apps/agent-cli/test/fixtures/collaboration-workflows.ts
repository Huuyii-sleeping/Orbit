import {
  builtinNodeRegistry, type AgentVersion, type BuiltinNodeType, type BuiltinNodeConfigMap,
  type BuiltinWorkflowNode, type WorkflowDraft, type WorkflowEdge, type ValueOrVariable,
} from "@orbit/workflow-core";

/** 协作场景使用产品节点契约生成草稿，保留真实编译与调度路径。 */
export function collaborationNode<T extends BuiltinNodeType>(type: T, id: string, config: BuiltinNodeConfigMap[T]): BuiltinWorkflowNode<T> {
  const definition = builtinNodeRegistry.get(type)!;
  return { kind: "builtin", type, id, label: id, version: definition.version, position: { x: 0, y: 0 }, config, ports: definition.createPorts(config) };
}

export function collaborationEdge(source: string, port: string, target: string, targetPort = "in"): WorkflowEdge {
  return { id: `${source}-${port}-${target}`, source: { nodeId: source, portId: port }, target: { nodeId: target, portId: targetPort } };
}

const payload: ValueOrVariable = { kind: "variable", ref: { scope: "workflow-input", inputId: "payload" } };
export const resultBinding = (id: string): ValueOrVariable => ({ kind: "variable", ref: { scope: "node-output", nodeId: id, portId: "result" } });

function agent(version: AgentVersion, bindings: Record<string, ValueOrVariable>) {
  return { ...collaborationNode("agent", version.agentProfileId, {
    ...builtinNodeRegistry.get("agent")!.createDefaultConfig(), agentProfileId: version.agentProfileId,
    agentVersionId: version.id, outputSchema: version.outputSchema, inputBindings: bindings,
  }), execution: { maxAttempts: 1, idempotent: true } };
}

function draft(id: string): WorkflowDraft {
  return { schemaVersion: 2, id, name: id, summary: "", revision: 0, createdAt: 1, updatedAt: 1, nodes: [], edges: [] };
}

function start() {
  return collaborationNode("start", "start", { inputs: [{ id: "payload", name: "业务输入", dataType: "object", required: true }] });
}

function end() {
  return collaborationNode("end", "end", { outputs: [{ id: "result", name: "结果", value: { scope: "node-output", nodeId: "agent-3", portId: "result" } }] });
}

/** 三个异构分析 Agent 并行，聚合后由第四个 Agent 报告；可设置并发与汇总形式。 */
export function parallelAgentWorkflow(versions: AgentVersion[], concurrency = 3, strategy: "ordered" | "by-branch" = "by-branch"): WorkflowDraft {
  const parallel = collaborationNode("parallel", "parallel", {
    ...builtinNodeRegistry.get("parallel")!.createDefaultConfig(),
    branches: versions.slice(0, 3).map((version, index) => ({ id: `branch-${index}`, label: version.name })), maxConcurrency: concurrency,
  });
  const merge = collaborationNode("merge", "merge", { parallelNodeId: "parallel", strategy, allowMissing: false });
  const source = draft("parallel-agents");
  source.nodes = [start(), parallel, ...versions.slice(0, 3).map((version) => agent(version, { payload })), merge,
    agent(versions[3]!, { payload, branches: resultBinding("merge") }), end()];
  source.edges = [collaborationEdge("start", "out", "parallel"), ...versions.slice(0, 3).flatMap((version, index) => [
    collaborationEdge("parallel", `branch-${index}`, version.agentProfileId),
    collaborationEdge(version.agentProfileId, "result", "merge", "branches"),
  ]), collaborationEdge("merge", "result", "agent-3"), collaborationEdge("agent-3", "result", "end")];
  return source;
}

/** 审校通过直接报告，否则修订；汇合节点使用实际选中路径的输入。 */
export function conditionalAgentWorkflow(versions: AgentVersion[]): WorkflowDraft {
  const condition = collaborationNode("condition", "condition", {
    ...builtinNodeRegistry.get("condition")!.createDefaultConfig(), expression: "review.approved === true",
    inputBindings: { review: { kind: "variable", ref: { scope: "node-output", nodeId: "agent-0", portId: "result", path: ["payload"] } } },
  });
  const source = draft("conditional-agents");
  source.nodes = [start(), agent(versions[0]!, { payload }), condition,
    agent(versions[1]!, { payload, review: resultBinding("agent-0") }),
    collaborationNode("variable", "selected", { assignments: [] }),
    agent(versions[3]!, { payload, selected: resultBinding("selected") }), end()];
  source.edges = [collaborationEdge("start", "out", "agent-0"), collaborationEdge("agent-0", "result", "condition"),
    collaborationEdge("condition", "true", "selected"), collaborationEdge("condition", "false", "agent-1"),
    collaborationEdge("agent-1", "result", "selected"), collaborationEdge("selected", "result", "agent-3"), collaborationEdge("agent-3", "result", "end")];
  return source;
}
