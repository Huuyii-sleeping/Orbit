import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { isTerminalWorkflowRunStatus } from "@orbit/workflow-core";
import { vi } from "vitest";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { ModelConnectionStore } from "../../src/services/model-connection-store.js";
import { MastraAgentDefinitionRegistry } from "../../src/mastra/agents/definition-registry.js";
import { OrbitMastraAgentExecutionResolver } from "../../src/mastra/agents/execution-resolver.js";
import { MastraAgentRuntimeAdapter } from "../../src/mastra/adapters/agent-runtime-adapter.js";
import { MastraWorkflowRuntimeAdapter } from "../../src/mastra/adapters/workflow-runtime-adapter.js";
import { MastraWorkflowCompilerAdapter } from "../../src/mastra/workflows/compiler-adapter.js";
import { MastraWorkflowAgentNodeExecutor } from "../../src/mastra/workflows/agent-node-executor.js";
import { createBuiltinWorkflowExecutorRegistry } from "../../src/workflows/executors/index.js";
import { createAgentTestWorkflow, createTestAgentVersion } from "./agent-workflow.js";
import { startModelProvider } from "./model-provider.js";

/** 多场景测试：仅供应商 HTTP 模拟，保留真实模型解析、Agent、Workflow 和事件投影。 */
export async function createComposedAgentRuntime(options: {
  count?: number; failAt?: number; holdAt?: number; failFirstAt?: number;
  respond?: (role: number, input: Record<string, any>) => string | Promise<string>;
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "orbit-agent-matrix-"));
  let failAt = options.failAt;
  let holdAt = options.holdAt;
  let failedOnce = false;
  const provider = await startModelProvider({ textOnly: true, text: (body) => {
    const messages = body.messages as Array<{ role: string; content: string }>;
    const role = Number(messages.find((item) => item.role === "system" && item.content.includes("MATRIX_ROLE="))!.content.match(/MATRIX_ROLE=(\d+)/)![1]);
    const input = JSON.parse(messages.filter((item) => item.role === "user").at(-1)!.content);
    if (holdAt === role) provider.state.hold = true;
    if (options.failFirstAt === role && !failedOnce) { failedOnce = true; return '{"wrong":true}'; }
    if (failAt === role) return '{"wrong":true}';
    if (options.respond) return options.respond(role, input);
    return JSON.stringify({ payload: input.payload, trail: [...(input.trail ?? []), role] });
  } });
  const catalog = new ModelCatalog({ env: {}, connections: new ModelConnectionStore(join(root, "models")) });
  const connection = catalog.createConnection({ name: "Matrix", provider: "openai-compatible", modelId: "matrix", baseUrl: provider.baseUrl });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "matrix", level: LogLevel.ERROR }) });
  const agent = new MastraAgentRuntimeAdapter({ persistenceEnabled: false, resolver: new OrbitMastraAgentExecutionResolver({
    registry: new MastraAgentDefinitionRegistry({ mastra }), modelCatalog: catalog, defaultModel: "unset",
    modelPolicyService: { selectModel: vi.fn(async (_role, model) => ({ model, budgetAction: "allow" as const })), selectFallbackModel: vi.fn(), finalizeUsage: vi.fn() },
    promptSource: { core: "HOST_DEFAULT", tools: [], skills: [], rules: [] }, resolveTools: async () => ({}),
  }) });
  const versions = Array.from({ length: options.count ?? 3 }, (_, index) => {
    const version = createTestAgentVersion(`agent-${index}`, connection.reference);
    version.instructions = [`MATRIX_ROLE=${index}`];
    version.outputSchema = { type: "object", properties: { payload: { type: "object" }, trail: { type: "array", items: { type: "integer" } } }, required: ["payload", "trail"], additionalProperties: false };
    return version;
  });
  const executors = createBuiltinWorkflowExecutorRegistry().register(new MastraWorkflowAgentNodeExecutor({ runtime: agent, resolveVersion: (_profile, id) => versions.find((version) => version.id === id) }));
  const runtime = new MastraWorkflowRuntimeAdapter({ persistenceEnabled: false, compiler: new MastraWorkflowCompilerAdapter({ mastra, executors }) });
  const draft = createAgentTestWorkflow(versions, "");
  const start = draft.nodes.find((node) => node.kind === "builtin" && node.type === "start")!;
  if (start.kind !== "builtin" || start.type !== "start") throw new Error("missing start");
  start.config.inputs = [{ id: "payload", name: "业务输入", dataType: "object", required: true }];
  for (const [index, version] of versions.entries()) {
    const node = draft.nodes.find((item) => item.id === version.agentProfileId)!;
    if (node.kind !== "builtin" || node.type !== "agent") throw new Error("missing agent");
    node.execution = { maxAttempts: options.failFirstAt === undefined ? 1 : 2, retryBackoffMs: 0, idempotent: true };
    node.config.inputBindings = index === 0 ? { payload: { kind: "variable", ref: { scope: "workflow-input", inputId: "payload" } } } : {
      payload: { kind: "variable", ref: { scope: "node-output", nodeId: versions[index - 1]!.agentProfileId, portId: "result", path: ["payload"] } },
      trail: { kind: "variable", ref: { scope: "node-output", nodeId: versions[index - 1]!.agentProfileId, portId: "result", path: ["trail"] } },
    };
  }
  return {
    runtime, agent, versions, draft, provider,
    start: (payload: Record<string, unknown>) => runtime.start({ workflow: draft, agentDependencies: versions, mode: "draft", inputs: { payload }, requestContext: { ownerId: "matrix-qa" } }),
    finish: async (id: string, timeout = 10_000) => {
      await vi.waitFor(async () => { if (!isTerminalWorkflowRunStatus((await runtime.get(id))!.status)) throw new Error("still running"); }, { timeout, interval: 20 });
      return (await runtime.get(id))!;
    },
    recover: () => { failAt = undefined; holdAt = undefined; provider.state.hold = false; },
    close: async () => { await mastra.shutdown(); await provider.close(); rmSync(root, { recursive: true, force: true }); },
  };
}
