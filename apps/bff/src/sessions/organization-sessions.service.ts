import { assertOrganizationAgentContext } from "../agents/organization-agent-context.js";
import type { AgentVersionRepository } from "../agents/agent-version.repository.js";
import type { CreateOrganizationSession } from "@orbit/runtime-contracts";
import { OrganizationOperationsService } from "../identity/organization-operations.service.js";
import { OrganizationModelConnectionsRepository } from "../models/organization-model-connections.repository.js";
import { OrganizationSessionsRepository } from "./organization-sessions.repository.js";
import { OrganizationSessionError } from "./organization-sessions.errors.js";
import { OrganizationSkillsService } from "../skills/organization-skills.service.js";
import { randomUUID } from "node:crypto";

function object(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new OrganizationSessionError(400, "SESSION_INPUT_INVALID", "会话参数无效。");
  return value as Record<string, unknown>;
}
function fields(value: unknown, allowed: string[]) {
  const data = object(value);
  if (Object.keys(data).some((key) => !allowed.includes(key))) throw new OrganizationSessionError(400, "SESSION_INPUT_INVALID", "会话包含不支持的字段。");
  return data;
}
function text(value: unknown, limit: number) {
  if (typeof value !== "string" || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) throw new OrganizationSessionError(400, "SESSION_INPUT_INVALID", "会话字段无效。");
  return value.trim();
}
function revision(data: Record<string, unknown>) {
  if (!Number.isSafeInteger(data.expectedRevision) || Number(data.expectedRevision) < 0) throw new OrganizationSessionError(400, "SESSION_INPUT_INVALID", "会话 revision 无效。");
  return Number(data.expectedRevision);
}

/** M3 控制面：会话默认私有，共享必须显式操作，聊天入口受独立部署开关限制。 */
export class OrganizationSessionsService {
  constructor(private readonly sessions: OrganizationSessionsRepository, private readonly operations: OrganizationOperationsService,
    private readonly versions: AgentVersionRepository, private readonly models: OrganizationModelConnectionsRepository, private readonly skills?: OrganizationSkillsService) {}

  list(input: { limit?: number; cursor?: string } = {}) { this.operations.require("session.read"); return this.sessions.list(input); }
  get(id: string) { this.operations.require("session.read"); return this.sessions.get(id); }

  /** 发送、压缩需要技能使用权限；只读历史与取消不因此新增模型调用权限。 */
  assertSkillUse(id: string) {
    const session = this.get(id);
    const version = this.versions.resolvePublishedVersion(session.agentProfileId, session.agentVersionId);
    if (!version) throw new OrganizationSessionError(404, "SESSION_AGENT_NOT_FOUND", "会话 Agent 不存在。");
    this.skills?.assertUse(version.skillPolicy.bindings);
  }

  /** 受信 Agent 回调仅查最新持久化可见性；用户角色在公共入口验证，后台不采信自报角色。 */
  execution(id: string, purpose: "read" | "execute" = "execute") {
    const session = this.sessions.get(id);
    const version = this.versions.resolvePublishedVersion(session.agentProfileId, session.agentVersionId);
    if (!version || !version.modelId || version.toolPolicy.allowedToolIds.length || version.skillPolicy.bindings.length && !this.skills) throw new OrganizationSessionError(403, "SESSION_CAPABILITY_NOT_ISOLATED", "会话执行配置不可用。");
    const skillInstructions = purpose === "execute" ? this.skills?.instructions(version.skillPolicy.bindings) ?? [] : [];
    const instructions = [...version.instructions, ...skillInstructions];
    if (purpose === "execute") assertOrganizationAgentContext(instructions);
    return { ...session, modelReference: version.modelId, instructions };
  }

  create(value: unknown) {
    this.operations.require("session.create"); this.operations.require("model.use");
    const data = fields(value, ["title", "agentProfileId", "agentVersionId"]);
    const input: CreateOrganizationSession = { title: text(data.title, 120), agentProfileId: text(data.agentProfileId, 80), agentVersionId: text(data.agentVersionId, 80) };
    const version = this.versions.resolvePublishedVersion(input.agentProfileId, input.agentVersionId);
    if (!version) throw new OrganizationSessionError(404, "SESSION_AGENT_NOT_FOUND", "会话 Agent 版本不存在。");
    if (version.toolPolicy.allowedToolIds.length || version.skillPolicy.bindings.length && !this.skills) throw new OrganizationSessionError(403, "SESSION_CAPABILITY_NOT_ISOLATED", "会话暂不支持工具或技能。");
    if (!version.modelId || !/^org-connection:[a-f0-9-]{36}$/.test(version.modelId)) throw new OrganizationSessionError(422, "SESSION_MODEL_REQUIRED", "会话必须使用固定组织模型连接。");
    this.models.forUse(version.modelId);
    assertOrganizationAgentContext([...version.instructions, ...(this.skills?.assertUse(version.skillPolicy.bindings) ?? [])]);
    const id = randomUUID();
    return this.operations.mutate({ type: "session", id }, "session.create", () => this.sessions.create(input, id), "session.create");
  }

  changeVisibility(id: string, value: unknown) {
    this.operations.require("session.manage"); const data = fields(value, ["expectedRevision", "visibility"]);
    if (data.visibility !== "private" && data.visibility !== "organization") throw new OrganizationSessionError(400, "SESSION_INPUT_INVALID", "会话可见性无效。");
    const visibility = data.visibility; const expectedRevision = revision(data);
    return this.operations.mutate({ type: "session", id }, "session.share", () => this.sessions.change(id, expectedRevision, { visibility }), "session.manage");
  }

  remove(id: string, value: unknown): void {
    this.operations.require("session.manage"); const data = fields(value, ["expectedRevision"]); const expectedRevision = revision(data);
    this.operations.mutate({ type: "session", id }, "session.delete", () => this.sessions.change(id, expectedRevision, { deleted: true }), "session.manage");
  }
}
