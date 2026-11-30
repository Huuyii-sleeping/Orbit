import { expect, it } from "vitest";
import { createComposedAgentRuntime } from "../fixtures/composed-agent-runtime.js";
import { collaborationNode as node, collaborationEdge as edge } from "../fixtures/collaboration-workflows.js";

it("Loop 两轮复用同一 Agent 节点时，独立实例与 child 都保持成功终态", async () => {
  const qa = await createComposedAgentRuntime({ count: 1 });
  try {
    const agent = qa.draft.nodes.find((item) => item.id === "agent-0")!;
    if (agent.kind !== "builtin" || agent.type !== "agent") throw new Error("fixture");
    agent.config.inputBindings = { payload: { kind: "literal", value: { id: "loop", zero: 0 } } };
    const workflow = { ...qa.draft, id: "loop-agent-lifecycle", nodes: [
      node("start", "start", { inputs: [] }),
      node("loop", "cycle", {
        mode: "while", condition: "iteration < 2", initialVariables: [], maxIterations: 2, timeoutMs: 10_000, inputBindings: [],
        body: { id: "body", inputs: [], nodes: [agent], edges: [], outputs: [{ id: "result", name: "Result", dataType: "object", value: { scope: "node-output", nodeId: agent.id, portId: "result" } }] },
      }),
      node("end", "end", { outputs: [] }),
    ], edges: [edge("start", "out", "cycle"), edge("cycle", "output:result", "end")] };
    const run = await qa.finish((await qa.runtime.start({ workflow, agentDependencies: qa.versions, mode: "draft", requestContext: { ownerId: "qa" } })).id);
    expect(run.status).toBe("succeeded");
    expect(Object.values(run.childRuns ?? {}).map((child) => child.status)).toEqual(["succeeded", "succeeded"]);
    const instances = Object.values(run.nodeInstances ?? {}).filter((instance) => instance.nodeId === agent.id);
    expect(instances.map((instance) => instance.iterationIndex).sort()).toEqual([0, 1]);
    expect(new Set(instances.map((instance) => instance.instanceId)).size).toBe(2);
    expect(instances.every((instance) => instance.status === "succeeded")).toBe(true);
    expect(Object.values(run.nodeInstances ?? {}).every((instance) => instance.status === "succeeded")).toBe(true);
  } finally { await qa.close(); }
});

it("Subworkflow 内部开始结束节点不会覆盖逻辑 child 的终态", async () => {
  const qa = await createComposedAgentRuntime({ count: 1 });
  try {
    const version = { ...qa.draft, id: "child-v1", workflowId: qa.draft.id, version: 1, contentHash: "fixed-child-hash", createdBy: "qa" };
    const config = { workflowId: version.workflowId, versionId: version.id, contentHash: version.contentHash,
      inputBindings: [{ inputId: "payload", value: { kind: "literal" as const, value: { id: "nested" } } }],
      outputBindings: [{ outputId: "result", name: "Result", dataType: "object" as const }] };
    const workflow = { ...qa.draft, id: "nested-lifecycle", nodes: [node("start", "start", { inputs: [] }), node("subworkflow", "nested", config), node("end", "end", { outputs: [] })],
      edges: [edge("start", "out", "nested", "input:payload"), edge("nested", "output:result", "end")] };
    const run = await qa.finish((await qa.runtime.start({ workflow, workflowDependencies: [version], agentDependencies: qa.versions, mode: "draft", requestContext: { ownerId: "qa" } })).id);
    expect(run.status).toBe("succeeded");
    const children = Object.values(run.childRuns ?? {});
    expect(children).toHaveLength(2);
    expect(children.every((child) => child.status === "succeeded")).toBe(true);
    const nested = children.find((child) => child.parentNodeId === "nested")!;
    expect(nested.childRunId).toMatch(/^workflow-child-/);
    expect(run.nodeInstances?.[`nested::${nested.instanceId}`]?.status).toBe("succeeded");
  } finally { await qa.close(); }
});
