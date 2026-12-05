import { standardSchemaToJSONSchema } from "@mastra/core/schema";
import type { Processor } from "@mastra/core/processors";
import { prepareBuilderContext, builderTokens, builderContextWindow } from "./builder-context.js";
import { summarizeBuilderHistory } from "./builder-summary.js";
import { BuilderTextRedactor } from "./builder-text-redactor.js";
import { redactMastraBoundaryValue } from "../adapters/redaction.js";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createTool } from "@mastra/core/tools";
import type { Mastra } from "@mastra/core/mastra";
import type { MastraMemory } from "@mastra/core/memory";
import { z } from "zod";
import { parseAgentBuilderPlan, type AgentInputMessage, type AgentBuilderEvent, type AgentBuilderOperation, type AgentBuilderTurnInput, type AgentBuilderTurnResult } from "@orbit/runtime-contracts";
import { loadSkill, toPromptSkillBlocks } from "../../skills/loader.js";
import { ModelCatalog } from "../models/model-catalog.js";
import { MastraAgentDefinitionRegistry } from "../agents/definition-registry.js";
import { OrbitMastraAgentExecutionResolver } from "../agents/execution-resolver.js";
import { ModelPolicyService, type ModelPolicyServiceLike } from "../../services/model-policy-service.js";

/** 主 Agent 的受控配置工具；只改变本轮方案，不直接写入用户卡片。 */
export class MastraAgentBuilderAdapter {
  constructor(private readonly options: { mastra: Mastra; memory?: MastraMemory; catalog?: ModelCatalog; policy?: ModelPolicyServiceLike }) {}

  async turn(input: AgentBuilderTurnInput, emit: (event: AgentBuilderEvent) => void, signal: AbortSignal): Promise<AgentBuilderTurnResult> {
    if (!input || !input.sessionId || !input.turnId || !input.modelId || typeof input.message !== "string" || !input.message.trim() || input.message.length > 4000 || !Array.isArray(input.history) || !Array.isArray(input.catalog?.models) || !Array.isArray(input.catalog?.skills) || JSON.stringify(input).length > 1_000_000) throw new Error("搭建上下文无效或过长，请开启新的搭建会话。");
    let plan = parseAgentBuilderPlan(input.plan);
    const operations: AgentBuilderOperation[] = [];
    let calls = 0;
    const report = (operation: AgentBuilderOperation) => { operations.push(operation); emit({ type: "operation", operation }); };
    const check = () => { signal.throwIfAborted(); if (++calls > 12) throw new Error("本轮工具操作超过上限，请分步完成设计。"); };
    const tools = {
      read_builder_catalog: createTool({ id: "read_builder_catalog", description: "读取可用模型和已安装 Skill，返回真实 ID，不含密钥。", inputSchema: z.object({}).strict(), execute: async () => {
        check(); report({ tool: "read_builder_catalog", status: "succeeded", detail: "已读取模型与技能目录", fields: [] }); return input.catalog;
      } }),
      read_agent_plan: createTool({ id: "read_agent_plan", description: "读取当前单 Agent 方案，修改前以它为准。", inputSchema: z.object({}).strict(), execute: async () => {
        check(); report({ tool: "read_agent_plan", status: "succeeded", detail: "已读取当前 Agent 方案", fields: [] }); return plan;
      } }),
      update_agent_plan: createTool({ id: "update_agent_plan", description: "只更新明确需要修改的方案字段，其他字段保留。不会创建、发布或运行 Agent。", inputSchema: z.object({
        name: z.string().max(36).optional(), description: z.string().max(140).optional(),
        systemPrompt: z.string().max(1300).optional(), preferences: z.string().max(240).optional(),
        modelId: z.string().max(200).optional(), skillIds: z.array(z.string()).max(24).optional(),
      }).strict(), execute: async patch => {
        check();
        try {
          const candidate = parseAgentBuilderPlan({ ...plan, ...patch });
          if (candidate.modelId && !input.catalog.models.some(model => model.reference === candidate.modelId)) throw new Error("运行模型不在可用目录中。");
          if (candidate.skillIds.some(id => !input.catalog.skills.some(skill => skill.id === id))) throw new Error("Skill 不存在或尚未安装。");
          const fields = Object.keys(patch).filter(key => JSON.stringify(plan[key as keyof typeof plan]) !== JSON.stringify(candidate[key as keyof typeof plan]));
          plan = candidate;
          report({ tool: "update_agent_plan", status: "succeeded", detail: fields.length ? "已更新 Agent 设计方案，尚未保存到卡片" : "方案配置未发生变化", fields });
          return { ok: true, currentPlan: plan, changedFields: fields };
        } catch (error) {
          const message = error instanceof Error ? error.message : "方案修改失败";
          report({ tool: "update_agent_plan", status: "failed", detail: message, fields: [] });
          return { ok: false, error: message, currentPlan: plan };
        }
      } }),
    };
    // 指定仓库内置 Skill 根，不允许同名用户技能覆盖产品搭建规则。
    const skill = loadSkill("agent-authoring", { roots: [fileURLToPath(new URL("../../../../../skills", import.meta.url))] });
    if (!skill) throw new Error("内置 Agent 配置 Skill 不可用。");
    const turnThread = `builder:${input.sessionId}:${input.turnId}`;
    const messages: AgentInputMessage[] = [];
    const command = {
      agentId: `orbit-agent-builder-${input.turnId}`, agentVersion: "1.0.0", modelId: input.modelId,
      sessionId: input.sessionId, resourceId: `builder:${input.sessionId}`, threadId: turnThread,
      skillBindings: [], requestContext: { ownerId: "local-builder" },
      policy: { allowedToolIds: Object.keys(tools), allowedSkillIds: [] },
      messages,
    };
    const registeredIds = new Set<string>();
    const registry = new MastraAgentDefinitionRegistry({ mastra: { addAgent: (agent, key) => {
      const id = key ?? agent.id;
      if (!id) throw new Error("搭建 Agent 注册缺少身份。");
      registeredIds.add(id);
      return this.options.mastra.addAgent(agent, key);
    } } });
    const catalog = this.options.catalog ?? new ModelCatalog();
    const secrets: string[] = [];
    const resolver = new OrbitMastraAgentExecutionResolver({ registry, modelCatalog: catalog, modelPolicyService: this.options.policy ?? new ModelPolicyService(), defaultModel: input.modelId, promptSource: { core: "", tools: [], skills: [], rules: [] }, memory: this.options.memory, resolveTools: async () => tools });
    const startedAt = Date.now();
    const contextWindow = builderContextWindow();
    const outputReserveTokens = Math.min(4096, Math.floor(contextWindow / 4));
    const toolTokens = builderTokens(Object.entries(tools).map(([name, tool]) => ({ name, description: tool.description, schema: tool.inputSchema ? standardSchemaToJSONSchema(tool.inputSchema) : {} })));
    let budgetFailure = "";
    const budgetGuard = {
      id: "orbit-builder-context-budget",
      processInputStep: async ({ messages, systemMessages, abort }) => {
        if (builderTokens({ systemMessages, messages: messages.map(({ role, content }) => ({ role, content: content.parts })) }) + toolTokens + outputReserveTokens > contextWindow) {
          budgetFailure = "搭建工具循环超过上下文预算，请缩小需求；本轮未保存。";
          abort(budgetFailure);
        }
      },
    } satisfies Processor;

    try {
      signal.throwIfAborted();
      const apiKey = catalog.resolve(input.modelId).apiKey;
      if (apiKey) secrets.push(apiKey);
      const redactor = new BuilderTextRedactor(secrets);
      const context = await prepareBuilderContext({ history: input.history, memory: input.memory, plan, message: input.message, skillBlocks: toPromptSkillBlocks([skill]), toolTokens, contextWindow, sessionRevision: input.sessionRevision ?? 0 }, (previous, messages, signal) => summarizeBuilderHistory({ resolver, modelId: input.modelId, sessionId: input.sessionId, previous, messages, signal, secrets, processors: [budgetGuard] }), signal);
      command.messages = context.messages;
      const resolution = await resolver.resolve(command, { mastraThreadId: turnThread, mastraResourceId: command.resourceId });
      signal.throwIfAborted();
      // 每轮 Memory 独立，以已持久化的完整会话重建；取消半轮不会污染下一轮历史。
      const output = await resolution.executor.stream(command.messages, { ...resolution.executionOptions, maxSteps: 8, modelSettings: { maxOutputTokens: outputReserveTokens }, inputProcessors: [budgetGuard], runId: randomUUID(), abortSignal: signal });
      const completion = Promise.allSettled([output.text, output.finishReason, output.totalUsage]);
      let textLength = 0;
      for await (const chunk of output.fullStream) {
        signal.throwIfAborted();
        if (chunk.type === "text-delta" && typeof chunk.payload?.text === "string") {
          textLength += chunk.payload.text.length;
          if (textLength > 20_000) throw new Error("搭建回复过长，请缩小本轮需求后重试。");
          const delta = redactor.push(chunk.payload.text);
          if (delta) emit({ type: "text", delta });
        }
      }
      const [text, finish, usage] = await completion;
      signal.throwIfAborted();
      if (text.status === "rejected") throw text.reason;
      if (finish.status === "rejected") throw finish.reason;
      if (usage.status === "fulfilled") await resolution.finalizeUsage(usage.value, Date.now() - startedAt);
      if (budgetFailure) throw new Error(budgetFailure);
      if (output.tripwire || finish.value === "length") throw new Error("本轮搭建超过预算或回复被截断，方案未保存，请缩小需求。 ");
      if (output.error || finish.value === "error") throw output.error ?? new Error("模型未能完成本轮搭建。");
      if (!text.value.trim()) throw new Error("模型未返回设计说明，请重试。");
      const tail = redactor.push("", true);
      if (tail) emit({ type: "text", delta: tail });
      return { text: String(redactMastraBoundaryValue(text.value, secrets)), plan, operations, skillVersion: "agent-authoring@1.0.0", ...(context.memory ? { memory: context.memory } : {}), contextSnapshot: context.snapshot };
    } catch (error) {
      throw new Error(String(redactMastraBoundaryValue(error instanceof Error ? error.message : "搭建执行失败。", secrets)));
    } finally {
      for (const id of registeredIds) this.options.mastra.removeAgent(id);
      // 临时工具 Memory 不作为续聊权威；完成消息与方案已经交回 BFF 持久化。
      await this.options.memory?.deleteThread(turnThread);
    }
  }
}
