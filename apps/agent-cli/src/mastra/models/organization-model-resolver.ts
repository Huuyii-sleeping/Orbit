import { Agent } from "@mastra/core/agent";
import { ModelsDevGateway, getProviderConfig } from "@mastra/core/llm";
import { noopLogger } from "@mastra/core/logger";
import { ORGANIZATION_MODEL_LIMITS as limits, type AgentUsage, type OrganizationModelCompletion, type OrganizationModelConnectionRevision } from "@orbit/runtime-contracts";
import { logWorkflowModelInvocation, recordOrganizationModelMetrics, requireServiceTenant } from "@orbit/service-auth";
import type { LlmNodeConfig } from "@orbit/workflow-core";
import type { MastraWorkflowAgentResolver } from "../workflows/agent-executor.js";
import { ModelInvocationClient } from "../../services/model-invocation-client.js";
import { OrganizationModelKeyReader } from "../../services/organization-model-key-reader.js";
import { createModelEgressProxy } from "../../services/model-egress-proxy.js";
import { ModelExecutionError } from "../../services/model-execution-error.js";
import { ModelSecretRedactor } from "../../services/model-secret-redactor.js";
import type { AgentInputMessage } from "@orbit/runtime-contracts";

const invocationFailureCodes = new Set([
  "MODEL_UPSTREAM_ERROR", "MODEL_EGRESS_DENIED", "MODEL_CANCELLED", "MODEL_TIMEOUT",
  "MODEL_CREDENTIAL_UNAVAILABLE", "MODEL_CONTROL_UNAVAILABLE", "MODEL_INPUT_LIMIT", "MODEL_RESPONSE_LIMIT",
]);

/** 工作流与会话共用的无工具模型执行面，统一经过组织额度、凭据和网络出口。 */
export type OrganizationTextRequest = {
  reference: string; runId: string; nodeId: string; instructions?: string; messages: AgentInputMessage[];
  signal: AbortSignal; onDelta(delta: string): void; temperature?: number;
};
export interface OrganizationTextGenerator {
  generateText(input: OrganizationTextRequest): Promise<{ text: string; usage?: AgentUsage }>;
}

class OrganizationGateway extends ModelsDevGateway {
  constructor(connection: OrganizationModelConnectionRevision, private readonly url: string) {
    const config = connection.provider === "openai-compatible" ? { name: connection.provider, apiKeyEnvVar: [], models: [], gateway: "models.dev", url }
      : getProviderConfig(connection.provider);
    if (!config) throw new ModelExecutionError();
    super({ [connection.provider]: { ...config, apiKeyEnvVar: [], url } });
  }
  override buildUrl() { return this.url; }
}

/** 每次 LLM 调用重新授权、预留、读取凭据；不进入进程级 Agent registry 或本机模型策略。 */
export class OrganizationWorkflowModelResolver implements MastraWorkflowAgentResolver {
  constructor(private readonly options: {
    control: Pick<ModelInvocationClient, "begin" | "complete">;
    keys: Pick<OrganizationModelKeyReader, "read">;
    proxy?: typeof createModelEgressProxy;
    /** 宿主可缩短总时限，不能扩大产品上限。 */
    timeoutMs?: number;
  }) {}

  async stream(input: Parameters<MastraWorkflowAgentResolver["stream"]>[0]) {
    const config = input.node.config as LlmNodeConfig;
    return this.generateText({ reference: config.model, runId: input.runId, nodeId: input.node.id,
      instructions: config.systemPrompt, messages: [{ role: "user", content: input.prompt }], signal: input.signal, onDelta: input.onDelta, temperature: config.temperature });
  }

  async generateText(input: OrganizationTextRequest) {
    requireServiceTenant();
    if (Buffer.byteLength(`${input.instructions ?? ""}\n${input.messages.map((message) => message.content).join("\n")}`, "utf8") > limits.promptBytes) throw new ModelExecutionError("MODEL_INPUT_LIMIT");
    if (!/^org-connection:[a-f0-9-]{36}$/.test(input.reference)) throw new ModelExecutionError("MODEL_CONTROL_UNAVAILABLE");
    const timeoutMs = Math.max(1, Math.min(this.options.timeoutMs ?? limits.timeoutMs, limits.timeoutMs));
    const timeout = AbortSignal.timeout(timeoutMs); const signal = AbortSignal.any([input.signal, timeout]);
    const startedAt = performance.now();
    const invocation = await this.options.control.begin({ reference: input.reference, runId: input.runId, nodeId: input.nodeId }, signal);
    let proxy: Awaited<ReturnType<typeof createModelEgressProxy>> | undefined;
    let report: OrganizationModelCompletion = { outcome: "failed", errorCode: "MODEL_UPSTREAM_ERROR" };
    let result: { text: string; usage?: AgentUsage } | undefined;
    let failure: ModelExecutionError | undefined;
    try {
      if (invocation.expiresAt - Date.now() < limits.timeoutMs) throw new ModelExecutionError("MODEL_CONTROL_UNAVAILABLE");
      const apiKey = await this.options.keys.read(invocation.connection.credential, signal);
      const baseURL = invocation.connection.baseUrl ?? getProviderConfig(invocation.connection.provider)?.url;
      if (!baseURL) throw new ModelExecutionError("MODEL_EGRESS_DENIED");
      proxy = await (this.options.proxy ?? createModelEgressProxy)({ baseURL, provider: invocation.connection.provider, apiKey, signal });
      const gateway = new OrganizationGateway(invocation.connection, proxy.baseURL);
      // SDK 与 Mastra 仅持有一次性回环地址和占位密钥；真实 Key 仅在出口注入。
      const model = await gateway.resolveLanguageModel({ providerId: invocation.connection.provider, modelId: invocation.connection.modelId, apiKey: "orbit-proxy-placeholder" });
      const agent = new Agent({ id: invocation.id, name: "Organization model", instructions: input.instructions ?? "Execute this request.", model, tools: {}, maxRetries: 0 });
      // SDK 失败对象可能包含原始消息和出口地址，技术日志由下方固定字段生成。
      agent.__registerPrimitives({ logger: noopLogger });
      const output = await agent.stream(input.messages as never, { abortSignal: signal, activeTools: [], maxSteps: 1,
        modelSettings: { maxOutputTokens: limits.maxOutputTokens, maxRetries: 0, ...(input.temperature === undefined ? {} : { temperature: input.temperature }) } });
      const redactor = new ModelSecretRedactor(apiKey);
      for await (const chunk of output.fullStream) {
        if (chunk.type === "error") throw proxy.failure() ?? new ModelExecutionError();
        if (chunk.type === "text-delta") {
          const delta = (chunk.payload as { text?: unknown }).text;
          if (typeof delta === "string") {
            // 密钥可能跨多个 text-delta；保留足够尾部后再输出，避免分块绕过脱敏。
            const safe = redactor.push(delta); if (safe) input.onDelta(safe);
          }
        }
      }
      if (signal.aborted) throw new ModelExecutionError();
      const tail = redactor.finish(); if (tail) input.onDelta(tail);
      const [text, rawUsage] = await Promise.all([output.text, output.totalUsage]);
      const usage = rawUsage as AgentUsage;
      const known = Number.isSafeInteger(usage?.inputTokens) && Number.isSafeInteger(usage?.outputTokens)
        && Number(usage.inputTokens) >= 0 && Number(usage.outputTokens) >= 0 && Number(usage.inputTokens) + Number(usage.outputTokens) > 0;
      report = { outcome: "succeeded", ...(known ? { inputTokens: usage.inputTokens!, outputTokens: usage.outputTokens! } : {}) };
      result = { text: text.split(apiKey).join("[REDACTED]"), ...(known ? { usage } : {}) };
    } catch (error) {
      failure = signal.aborted ? new ModelExecutionError(input.signal.aborted ? "MODEL_CANCELLED" : "MODEL_TIMEOUT")
        : error instanceof ModelExecutionError ? error : proxy?.failure() ?? new ModelExecutionError("MODEL_UPSTREAM_ERROR");
      if (error && typeof error === "object" && "code" in error && error.code === "MODEL_CREDENTIAL_UNAVAILABLE") failure = new ModelExecutionError("MODEL_CREDENTIAL_UNAVAILABLE");
      report = { outcome: input.signal.aborted ? "cancelled" : "failed", errorCode: failure.code };
    } finally { await proxy?.close(); }
    let settlement: "recorded" | "failed" = "failed";
    try {
      await this.options.control.complete(invocation.id, report);
      settlement = "recorded";
    } catch {
      throw new ModelExecutionError("MODEL_USAGE_UNAVAILABLE");
    } finally {
      const durationMs = performance.now() - startedAt;
      recordOrganizationModelMetrics(report.outcome, settlement, durationMs, report.inputTokens, report.outputTokens);
      const errorCode = report.errorCode && invocationFailureCodes.has(report.errorCode)
        ? report.errorCode : failure ? "MODEL_UPSTREAM_ERROR" : undefined;
      logWorkflowModelInvocation({
        runId: input.runId, invocationId: invocation.id, outcome: report.outcome, errorCode,
        upstreamStatus: proxy?.upstreamStatus(), usageKnown: report.inputTokens !== undefined,
        settlement, durationMs: Math.round(durationMs),
      });
    }
    if (failure) throw failure;
    return result!;
  }
}
