import { builderPendingHistory, validateBuilderMemoryResult } from "./builder-memory-state.js";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { normalizeAgentConfiguration, stableSerialize } from "@orbit/workflow-core";
import { agentBuilderPrompt, readAgentBuilderPrompt, parseAgentBuilderPlan, parseAgentBuilderResult, readAgentBuilderEvents, type AgentBuilderCatalog, type AgentBuilderEvent, type AgentBuilderPlan, type AgentBuilderSession, type AgentBuilderTurnResult, type ModelConnectionCatalog } from "@orbit/runtime-contracts";
import { AgentProfileService, AgentRevisionConflictError, AgentSkillBindingValidationError } from "../agents/agent-profile.service.js";
import { LocalStoreService } from "../storage/local-store.service.js";
import { SkillRegistryService } from "../skills/skill-registry.service.js";
import { AgentProxyService } from "../runtime-connection/agent-proxy.service.js";

/** 搭建会话的产品错误；保持错误码可识别，不回显请求体。 */
export class AgentBuilderError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) { super(message); }
}
const KEY = "agent-builder-sessions";

/** 产品权威方案和历史：与普通聊天分开保存，所有写入检查 revision。 */
@Injectable()
export class AgentBuilderService {
  private readonly active = new Set<string>();
  constructor(
    @Inject(LocalStoreService) private readonly store: LocalStoreService,
    @Inject(AgentProfileService) private readonly agents: AgentProfileService,
    @Inject(SkillRegistryService) private readonly skills: Pick<SkillRegistryService, "listSkills">,
    @Optional() @Inject(AgentProxyService) private readonly proxy?: AgentProxyService,
  ) {}

  async list() {
    return (await this.store.readSection<AgentBuilderSession[]>(KEY, [])).sort((a, b) => b.updatedAt - a.updatedAt).map(({ id, title, revision, updatedAt, agentId, agentRevision }) => ({ id, title, revision, updatedAt, agentId, agentRevision }));
  }
  async get(id: string) {
    const session = (await this.store.readSection<AgentBuilderSession[]>(KEY, [])).find(item => item.id === id);
    if (!session) throw new AgentBuilderError("BUILDER_NOT_FOUND", "搭建会话不存在。", 404);
    return session;
  }
  async create(input: { modelId: string; agentId?: string }) {
    if (typeof input?.modelId !== "string" || !input.modelId.trim() || input.modelId.length > 200) throw new AgentBuilderError("BUILDER_INVALID", "请选择规划模型。");
    const agent = input.agentId ? await this.agents.getAgent(input.agentId) : null;
    if (input.agentId && !agent) throw new AgentBuilderError("BUILDER_NOT_FOUND", "Agent 已不存在。", 404);
    const now = Date.now();
    const prompt = agent?.systemPrompt ?? "";
    const promptParts = readAgentBuilderPrompt(prompt);
    const plan: AgentBuilderPlan = { name: agent?.name ?? "", description: agent?.description ?? "", ...promptParts, modelId: agent?.configuration?.modelId || input.modelId, skillIds: agent?.skillIds ?? [] };
    // 既有超长职责不截断，明确阻断，避免编辑时静默丢失用户配置。
    parseAgentBuilderPlan(plan);
    const session: AgentBuilderSession = { id: randomUUID(), title: agent ? `调整 ${agent.name}` : "新 Agent 设计", revision: 0, modelId: input.modelId, plan, messages: [], operations: [], agentId: agent?.id ?? randomUUID(), ...(agent ? { agentRevision: agent.revision, appliedPlan: structuredClone(plan) } : {}), createdAt: now, updatedAt: now };
    await this.store.updateSection<AgentBuilderSession[]>(KEY, [], sessions => [session, ...sessions]);
    return session;
  }
  async catalog(): Promise<AgentBuilderCatalog> {
    const installed = (await this.skills.listSkills()).filter(skill => skill.installed);
    const result = await this.proxy?.proxyJson({ method: "GET", pathname: "/model-connections" });
    if (this.proxy && (!result?.ok || result.status >= 400)) throw new AgentBuilderError("BUILDER_UNAVAILABLE", "无法读取模型目录。", 502);
    const models = result?.body as ModelConnectionCatalog | undefined;
    return {
      models: [...(models?.connections ?? []).map(model => ({ reference: model.reference, name: model.name })), ...(models?.configuredModels ?? []).map(id => ({ reference: id, name: id })), ...(models?.defaultModel ? [{ reference: models.defaultModel, name: `默认 · ${models.defaultModel}` }] : [])].filter((model, index, list) => list.findIndex(item => item.reference === model.reference) === index),
      skills: installed.map(skill => ({ id: skill.id, name: skill.name, description: skill.description || skill.summary })),
    };
  }
  async updatePlan(id: string, revision: number, value: unknown) {
    this.ensureIdle(id);
    this.active.add(id);
    try {
      const current = await this.get(id);
      this.checkRevision(current, revision);
      const plan = await this.validate(value);
      return await this.save({ ...current, plan, title: plan.name || current.title }, revision);
    } finally { this.active.delete(id); }
  }
  async turn(id: string, input: { revision: number; modelId: string; message: string; turnId: string }, emit: (event: AgentBuilderEvent) => void, signal: AbortSignal) {
    this.ensureIdle(id);
    this.active.add(id);
    try {
      const current = await this.get(id);
      if (typeof input.message !== "string" || !input.message.trim() || input.message.length > 4000 || typeof input.turnId !== "string" || !/^[\w-]{1,80}$/.test(input.turnId)) throw new AgentBuilderError("BUILDER_INVALID", "请输入有效的搭建需求。");
      // 相同客户端 turnId 已完成时回放结果，不再调用模型。
      const previous = current.messages.find(message => message.id === input.turnId);
      if (previous) {
        if (previous.content !== input.message.trim()) throw new AgentBuilderError("BUILDER_CONFLICT", "该请求已用于其他消息，请重新发送。", 409);
        emit({ type: "session", session: current }); return;
      }
      this.checkRevision(current, input.revision);
      const catalog = await this.catalog();
      if (!catalog.models.some(model => model.reference === input.modelId)) throw new AgentBuilderError("BUILDER_INVALID", "规划模型已不可用，请重新选择。");
      const payload = { sessionId: id, turnId: input.turnId, modelId: input.modelId, message: input.message.trim(), sessionRevision: current.revision, memory: current.memory, plan: current.plan, history: builderPendingHistory(current), catalog };
      if (JSON.stringify(payload).length > 1_000_000) throw new AgentBuilderError("BUILDER_CONTEXT_LIMIT", "待归纳历史超过传输大小保护，完整记录仍保留；请分开整理设计。");
      if (!this.proxy) throw new AgentBuilderError("BUILDER_UNAVAILABLE", "搭建运行服务未连接。", 502);
      const response = await this.proxy.builderTurnStream(payload, signal);
      if (!response.ok || !response.body) throw new AgentBuilderError("BUILDER_UNAVAILABLE", "搭建服务未返回有效响应。", 502);
      let result: AgentBuilderTurnResult | undefined;
      for await (const event of readAgentBuilderEvents(response.body)) {
        signal.throwIfAborted();
        if (event.type === "result") result = event.result;
        else if (event.type === "error") throw new AgentBuilderError("BUILDER_MODEL_FAILED", event.message, 502);
        else if (event.type === "text" || event.type === "operation") emit(event);
      }
      signal.throwIfAborted();
      if (!result) throw new AgentBuilderError("BUILDER_MODEL_FAILED", "本轮设计未完整返回。", 502);
      result = parseAgentBuilderResult(result);
      const contextState = validateBuilderMemoryResult(current, result);
      const plan = await this.validate(result.plan);
      signal.throwIfAborted();
      const session = await this.save({ ...current, ...contextState, plan, modelId: input.modelId, title: plan.name || input.message.trim().slice(0, 36), messages: [...current.messages, { id: input.turnId, role: "user", content: input.message.trim(), at: Date.now() }, { id: `${input.turnId}-reply`, role: "assistant", content: result.text, at: Date.now(), operations: result.operations, skillVersion: result.skillVersion, planBefore: current.plan, planAfter: plan, contextSnapshot: contextState.contextSnapshot }], operations: result.operations }, current.revision);
      emit({ type: "session", session });
    } finally { this.active.delete(id); }
  }
  async apply(id: string, revision: number) {
    this.ensureIdle(id);
    this.active.add(id);
    try {
      const session = await this.get(id);
      this.checkRevision(session, revision);
      const plan = await this.validate(session.plan);
      if (!plan.name || !plan.systemPrompt || !plan.modelId) throw new AgentBuilderError("BUILDER_INVALID", "请先完善名称、职责与运行模型。");
      const bindings = (await this.skills.listSkills()).filter(skill => plan.skillIds.includes(skill.id) && skill.installed).map(skill => ({ skillId: skill.id, version: skill.installedVersion || skill.version, sourceType: skill.sourceType, registrySource: skill.registrySource }));
      if (bindings.length !== plan.skillIds.length) throw new AgentBuilderError("BUILDER_INVALID", "Skill 安装状态已变化，请重新加载目录并检查方案。");
      const existing = await this.agents.getAgent(session.agentId);
      const desired = { name: plan.name, description: plan.description, systemPrompt: agentBuilderPrompt(plan), skillIds: plan.skillIds, skills: bindings, configuration: { ...normalizeAgentConfiguration(existing?.configuration), modelId: plan.modelId } };
      const matches = existing && existing.name === desired.name && existing.description === desired.description && existing.systemPrompt === desired.systemPrompt && stableSerialize(existing.skills) === stableSerialize(bindings) && existing.configuration?.modelId === plan.modelId;
      if (session.agentRevision !== undefined && existing?.revision !== session.agentRevision && !matches) throw new AgentBuilderError("BUILDER_CONFLICT", "卡片已在其他位置修改，请重新从该卡片开启搭建会话。当前方案仍保留。", 409);
      // 新卡片使用会话预留 ID，写入成功但会话保存中断时可识别已完成操作。
      if (session.agentRevision === undefined && existing && !matches) throw new AgentBuilderError("BUILDER_CONFLICT", "卡片状态已变化，请重新读取。", 409);
      const saved = matches ? existing : existing ? await this.agents.updateAgent(existing.id, { ...desired, revision: existing.revision }) : await this.agents.createAgent(desired, session.agentId);
      if (!saved) throw new AgentBuilderError("BUILDER_NOT_FOUND", "Agent 已不存在。", 404);
      return await this.save({ ...session, agentRevision: saved.revision, appliedPlan: structuredClone(plan) }, session.revision);
    } catch (error) {
      if (error instanceof AgentRevisionConflictError) throw new AgentBuilderError("BUILDER_CONFLICT", "卡片已被其他请求修改，请重新从该卡片开启搭建会话。当前方案仍保留。", 409);
      if (error instanceof AgentSkillBindingValidationError) throw new AgentBuilderError("BUILDER_INVALID", "Skill 安装状态已变化，请重新加载目录并检查方案。");
      throw error;
    } finally { this.active.delete(id); }
  }
  private async validate(value: unknown) {
    let plan: AgentBuilderPlan;
    try { plan = parseAgentBuilderPlan(value); } catch (error) { throw new AgentBuilderError("BUILDER_INVALID", error instanceof Error ? error.message : "Agent 方案无效。"); }
    const catalog = await this.catalog();
    if (this.proxy && plan.modelId && !catalog.models.some(model => model.reference === plan.modelId)) throw new AgentBuilderError("BUILDER_INVALID", "运行模型已不可用。");
    if (plan.skillIds.some(id => !catalog.skills.some(skill => skill.id === id))) throw new AgentBuilderError("BUILDER_INVALID", "所选 Skill 不存在或尚未安装。");
    return plan;
  }
  private ensureIdle(id: string) { if (this.active.has(id)) throw new AgentBuilderError("BUILDER_BUSY", "本会话仍有操作进行中，请停止或等待完成。", 409); }
  private checkRevision(session: AgentBuilderSession, revision: number) { if (!Number.isSafeInteger(revision) || session.revision !== revision) throw new AgentBuilderError("BUILDER_CONFLICT", "搭建方案已更新，请重新加载会话。", 409); }
  private async save(session: AgentBuilderSession, revision: number) {
    let saved!: AgentBuilderSession;
    await this.store.updateSection<AgentBuilderSession[]>(KEY, [], sessions => sessions.map(current => {
      if (current.id !== session.id) return current;
      this.checkRevision(current, revision);
      saved = { ...session, revision: current.revision + 1, updatedAt: Date.now() };
      return saved;
    }));
    if (!saved) throw new AgentBuilderError("BUILDER_NOT_FOUND", "搭建会话不存在。", 404);
    return saved;
  }
}
