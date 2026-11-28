import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { expect, it, vi } from "vitest";
import { isTerminalWorkflowRunStatus } from "@orbit/workflow-core";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { ModelConnectionStore } from "../../src/services/model-connection-store.js";
import { MastraAgentDefinitionRegistry } from "../../src/mastra/agents/definition-registry.js";
import { OrbitMastraAgentExecutionResolver } from "../../src/mastra/agents/execution-resolver.js";
import { MastraAgentRuntimeAdapter } from "../../src/mastra/adapters/agent-runtime-adapter.js";
import { MastraWorkflowRuntimeAdapter } from "../../src/mastra/adapters/workflow-runtime-adapter.js";
import { MastraWorkflowCompilerAdapter } from "../../src/mastra/workflows/compiler-adapter.js";
import { MastraWorkflowAgentNodeExecutor, deriveChildAgentRunId } from "../../src/mastra/workflows/agent-node-executor.js";
import { createBuiltinWorkflowExecutorRegistry } from "../../src/workflows/executors/index.js";
import { createAgentTestWorkflow, createTestAgentVersion } from "../fixtures/agent-workflow.js";
import { startModelProvider } from "../fixtures/model-provider.js";

it("三 Agent 经真实 Mastra/SDK 交接多个上游字段，失败阻断下游，父取消传播到活动子 Agent", async () => {
  const root = mkdtempSync(join(tmpdir(), "orbit-composed-agents-"));
  let invalidReview = false;
  const provider = await startModelProvider({ textOnly: true, text: (body) => {
    const messages = JSON.stringify(body.messages);
    if (messages.includes("ROLE_REPORT")) return JSON.stringify({ text: "report-complete" });
    if (messages.includes("ROLE_REVIEW")) return invalidReview ? '{"wrong":true}' : JSON.stringify({ text: "review-complete" });
    return JSON.stringify({ text: "translation-complete" });
  } });
  const catalog = new ModelCatalog({ env: {}, connections: new ModelConnectionStore(join(root, "models")) });
  const original = catalog.createConnection({ name: "QA", provider: "openai-compatible", modelId: "qa-model", baseUrl: provider.baseUrl });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "single-agent", level: LogLevel.ERROR }) });
  const agent = new MastraAgentRuntimeAdapter({ persistenceEnabled: false, resolver: new OrbitMastraAgentExecutionResolver({
    registry: new MastraAgentDefinitionRegistry({ mastra }), modelCatalog: catalog, defaultModel: "unset-model",
    modelPolicyService: { selectModel: vi.fn(async (_role, model) => ({ model, budgetAction: "allow" as const })), selectFallbackModel: vi.fn(), finalizeUsage: vi.fn() },
    promptSource: { core: "HOST_CLI_ROLE", tools: [], skills: [], rules: [] },
    resolveTools: async () => ({}),
  }) });

  const versions = ["translate", "review", "report"].map((id) => {
    const v = createTestAgentVersion(id, original.reference); v.instructions = [`ROLE_${id.toUpperCase()}`]; return v;
  });
  const executors = createBuiltinWorkflowExecutorRegistry().register(new MastraWorkflowAgentNodeExecutor({ runtime: agent, resolveVersion: (_id, id) => versions.find((v) => v.id === id) }));
  const runtime = new MastraWorkflowRuntimeAdapter({ persistenceEnabled: false, compiler: new MastraWorkflowCompilerAdapter({ mastra, executors }) });
  const draft = createAgentTestWorkflow(versions, "source-text");
  const reportNode = draft.nodes.find((node) => node.kind === "builtin" && node.type === "agent" && node.id === "report")!;
  if (reportNode.kind !== "builtin" || reportNode.type !== "agent") throw Error("missing report");
  reportNode.config.inputBindings = {
    translation: { kind: "variable", ref: { scope: "node-output", nodeId: "translate", portId: "result", path: ["text"] } },
    review: { kind: "variable", ref: { scope: "node-output", nodeId: "review", portId: "result", path: ["text"] } },
  };
  async function start() { return runtime.start({ workflow: draft, agentDependencies: versions, mode: "draft", requestContext: { ownerId: "qa" } }); }
  async function finish(id: string) {
    await vi.waitFor(async () => expect(isTerminalWorkflowRunStatus((await runtime.get(id))!.status)).toBe(true), { timeout: 6000, interval: 20 });
    return (await runtime.get(id))!;
  }
  try {
    const success = await finish((await start()).id);
    expect(success.status).toBe("succeeded");
    expect(success.nodeRuns.report?.input).toEqual({ translation: "translation-complete", review: "review-complete" });
    const child = success.childRuns?.[deriveChildAgentRunId(success.id, "report", 1)];
    expect(child?.status).toBe("succeeded");
    expect(child?.agentVersion).toMatchObject({ id: "report-v1", modelId: original.reference, contentHash: "report-hash" });
    const reportRequest = provider.requests.find((r) => JSON.stringify(r.body.messages).includes("ROLE_REPORT"))!;
    expect(JSON.stringify(reportRequest.body.messages)).toContain("translation-complete");
    expect(JSON.stringify(reportRequest.body.messages)).toContain("review-complete");
    invalidReview = true;
    const before = provider.requests.length;
    const failed = await finish((await start()).id);
    expect(failed.status).toBe("failed");
    expect(failed.nodeRuns.review?.error?.code).toBe("WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID");
    expect(failed.nodeRuns.report?.status).toBe("skipped");
    expect(provider.requests.slice(before).some((r) => JSON.stringify(r.body.messages).includes("ROLE_REPORT"))).toBe(false);
    invalidReview = false; provider.state.hold = true;
    const count = provider.requests.length;
    const pending = await start();
    await vi.waitFor(() => expect(provider.requests.length).toBeGreaterThan(count));
    const cancelled = await runtime.cancel({ runId: pending.id });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.nodeRuns.translate?.status).toBe("cancelled");
    expect(cancelled.childRuns?.[deriveChildAgentRunId(pending.id, "translate", 1)]?.status).toBe("cancelled");
    await vi.waitFor(async () => expect((await agent.getRun(deriveChildAgentRunId(pending.id, "translate", 1)))?.status).toBe("cancelled"));
    provider.state.hold = false;
    expect((await finish((await start()).id)).status).toBe("succeeded");
  } finally { await mastra.shutdown(); await provider.close(); rmSync(root, { recursive: true, force: true }); }
}, 25_000);
