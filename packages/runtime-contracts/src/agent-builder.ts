import { parseBuilderMemory, parseBuilderContextSnapshot, type BuilderDesignMemory, type BuilderContextSnapshot } from "./agent-builder-memory.js";
/** 单 Agent 搭建方案。偏好在 D1 合并为实际职责，不授予工具或修改输出契约。 */
export type AgentBuilderPlan = {
  name: string;
  description: string;
  systemPrompt: string;
  preferences: string;
  modelId: string;
  skillIds: string[];
};
/** 搭建会话保存的用户与助手消息；工具记录独立保留。 */
export type AgentBuilderMessage = { id: string; role: "user" | "assistant"; content: string; at: number; operations?: AgentBuilderOperation[]; skillVersion?: string; planBefore?: AgentBuilderPlan; planAfter?: AgentBuilderPlan; contextSnapshot?: BuilderContextSnapshot };
/** 真实工具执行及方案差异；不把模型推理过程当作操作进度。 */
export type AgentBuilderOperation = { tool: string; status: "succeeded" | "failed"; detail: string; fields: string[] };
/** 可恢复的设计会话，与普通业务聊天、Agent 运行 Memory 隔离。 */
export type AgentBuilderSession = {
  id: string; title: string; revision: number; modelId: string;
  plan: AgentBuilderPlan; messages: AgentBuilderMessage[]; operations: AgentBuilderOperation[];
  agentId: string; agentRevision?: number; appliedPlan?: AgentBuilderPlan;
  memory?: BuilderDesignMemory;
  contextSnapshot?: BuilderContextSnapshot;
  createdAt: number; updatedAt: number;
};
/** 提供给主 Agent 的只读目录，不包含密钥或可调用的宿主工具。 */
export type AgentBuilderCatalog = {
  models: Array<{ reference: string; name: string }>;
  skills: Array<{ id: string; name: string; description: string }>;
};
/** 一轮搭建输入；产品保存的已完成历史重新装入本轮隔离 Memory。 */
export type AgentBuilderTurnInput = {
  sessionId: string; turnId: string; modelId: string; message: string;
  sessionRevision?: number; memory?: BuilderDesignMemory;
  history: AgentBuilderMessage[]; plan: AgentBuilderPlan; catalog: AgentBuilderCatalog;
};
/** 模型端只修改设计方案，创建或更新产品卡片由 BFF 显式 apply 执行。 */
export type AgentBuilderTurnResult = { text: string; plan: AgentBuilderPlan; operations: AgentBuilderOperation[]; skillVersion: string; memory?: BuilderDesignMemory; contextSnapshot?: BuilderContextSnapshot };
/** 两端共用的增量事件；最终 session 只由产品 BFF 发出。 */
export type AgentBuilderEvent =
  | { type: "text"; delta: string }
  | { type: "operation"; operation: AgentBuilderOperation }
  | { type: "result"; result: AgentBuilderTurnResult }
  | { type: "session"; session: AgentBuilderSession }
  | { type: "error"; message: string };

/** D1 参数统一严格校验，防止静默丢字段和自动授权。 */
export function parseAgentBuilderPlan(value: unknown): AgentBuilderPlan {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Agent 方案必须为对象。");
  const data = value as Record<string, unknown>;
  const limits = { name: 36, description: 140, systemPrompt: 1300, preferences: 240, modelId: 200 };
  if (Object.keys(data).some(key => !Object.hasOwn(limits, key) && key !== "skillIds")) throw new Error("Agent 方案包含不支持的配置字段。");
  for (const [key, limit] of Object.entries(limits)) {
    if (typeof data[key] !== "string" || (data[key] as string).length > limit) throw new Error(`请检查 ${key}，长度上限 ${limit}。`);
  }
  if (!Array.isArray(data.skillIds) || data.skillIds.length > 24 || data.skillIds.some(id => typeof id !== "string" || !id.trim() || id.length > 80) || new Set(data.skillIds).size !== data.skillIds.length) throw new Error("Skill 选择无效或重复。");
  return { name: String(data.name).trim(), description: String(data.description).trim(), systemPrompt: String(data.systemPrompt).trim(), preferences: String(data.preferences).trim(), modelId: String(data.modelId).trim(), skillIds: [...data.skillIds] };
}

const preferencePriority = "语言、语气、详略和排版以以下偏好为准，覆盖职责中的默认表达方式；不得改变业务、事实和权限边界。";

/** 偏好随实际 systemPrompt 生效，并进入现有 AgentVersion 快照。 */
export function agentBuilderPrompt(plan: AgentBuilderPlan) {
  return [plan.systemPrompt, plan.preferences ? `${preferencePriority}\n\n行为偏好：\n${plan.preferences}` : ""].filter(Boolean).join("\n\n");
}

/** 读取两端共用 NDJSON 事件；截断、超长或未知事件明确失败。 */
export async function* readAgentBuilderEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<AgentBuilderEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      let index: number;
      while ((index = pending.indexOf("\n")) >= 0) {
        if (index > 2_000_000) throw new Error("搭建响应过长。");
        const line = pending.slice(0, index); pending = pending.slice(index + 1);
        if (!line.trim()) continue;
        const event = JSON.parse(line) as AgentBuilderEvent;
        if (!event || !["text", "operation", "result", "session", "error"].includes(event.type)) throw new Error("搭建事件格式无效。");
        if (event.type === "text" && (typeof event.delta !== "string" || event.delta.length > 20_000)) throw new Error("搭建文本格式无效。");
        if (event.type === "error" && (typeof event.message !== "string" || event.message.length > 4000)) throw new Error("搭建错误格式无效。");
        if (event.type === "operation") event.operation = parseAgentBuilderOperation(event.operation);
        if (event.type === "result") event.result = parseAgentBuilderResult(event.result);
        yield event;
      }
      // 按单个事件限制，网络分片可能同时包含多个合法事件；完整 Session 含历史正文。
      if (pending.length > 2_000_000) throw new Error("搭建响应过长。");
      if (done) break;
    }
    if (pending.trim()) throw new Error("搭建响应未完整传输。");
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

/** 模型操作记录必须来自搭建工具，防止畸形事件进入会话或界面。 */
export function parseAgentBuilderOperation(value: unknown): AgentBuilderOperation {
  if (!value || typeof value !== "object") throw new Error("搭建操作格式无效。");
  const data = value as Record<string, unknown>;
  if (!["read_builder_catalog", "read_agent_plan", "update_agent_plan"].includes(String(data.tool))
    || (data.status !== "succeeded" && data.status !== "failed")
    || typeof data.detail !== "string" || data.detail.length > 2000
    || !Array.isArray(data.fields) || data.fields.length > 6
    || data.fields.some(field => typeof field !== "string" || !["name", "description", "systemPrompt", "preferences", "modelId", "skillIds"].includes(field))) throw new Error("搭建操作格式无效。");
  return { tool: String(data.tool), status: data.status, detail: data.detail, fields: [...data.fields] };
}

/** 完整回复通过校验后才可持久化，不接受空回复、虚构操作或多余方案参数。 */
export function parseAgentBuilderResult(value: unknown): AgentBuilderTurnResult {
  if (!value || typeof value !== "object") throw new Error("搭建结果格式无效。");
  const data = value as Record<string, unknown>;
  if (typeof data.text !== "string" || !data.text.trim() || data.text.length > 20_000
    || typeof data.skillVersion !== "string" || !data.skillVersion || data.skillVersion.length > 100
    || !Array.isArray(data.operations) || data.operations.length > 12) throw new Error("搭建结果格式无效。");
  return { text: data.text, plan: parseAgentBuilderPlan(data.plan), operations: data.operations.map(parseAgentBuilderOperation), skillVersion: data.skillVersion, ...(data.memory !== undefined ? { memory: parseBuilderMemory(data.memory) } : {}), ...(data.contextSnapshot !== undefined ? { contextSnapshot: parseBuilderContextSnapshot(data.contextSnapshot) } : {}) };
}

/** 恢复本轮及旧版合成提示词，防止再次编辑时重复累积偏好说明。 */
export function readAgentBuilderPrompt(prompt: string) {
  const marker = prompt.lastIndexOf("\n\n行为偏好：\n");
  if (marker < 0) return { systemPrompt: prompt, preferences: "" };
  let systemPrompt = prompt.slice(0, marker);
  if (systemPrompt.endsWith(`\n\n${preferencePriority}`)) systemPrompt = systemPrompt.slice(0, -preferencePriority.length - 2);
  return { systemPrompt, preferences: prompt.slice(marker + "\n\n行为偏好：\n".length) };
}
