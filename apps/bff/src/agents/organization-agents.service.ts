import type { OrganizationAgentProfile } from "@orbit/runtime-contracts";
import { assertOrganizationAgentContext } from "./organization-agent-context.js";
import { randomUUID } from "node:crypto";
import { createContentHash, normalizeAgentConfiguration } from "@orbit/workflow-core";
import { AgentProfileRepository } from "./agent-profile.repository.js";
import { normalizeAgentProfile } from "./agent-profile.service.js";
import type { AgentVersionRepository } from "./agent-version.repository.js";
import { OrganizationOperationsService } from "../identity/organization-operations.service.js";
import { OrganizationModelConnectionsRepository } from "../models/organization-model-connections.repository.js";
import { OrganizationSessionError } from "../sessions/organization-sessions.errors.js";
import { OrganizationSkillsService } from "../skills/organization-skills.service.js";
import { SopDatabase } from "../storage/sop-database.js";

function parse(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new OrganizationSessionError(400, "AGENT_INPUT_INVALID", "Agent 参数无效。");
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some((key) => !["name", "instructions", "modelReference", "expectedRevision", "skillReferences"].includes(key))) throw new OrganizationSessionError(400, "AGENT_INPUT_INVALID", "Agent 包含不支持的字段。");
  for (const [key, limit] of [["name", 80], ["instructions", 2000], ["modelReference", 80]] as const) {
    if (typeof data[key] !== "string" || !data[key].trim() || String(data[key]).length > limit || /\u0000/.test(String(data[key]))) throw new OrganizationSessionError(400, "AGENT_INPUT_INVALID", "Agent 字段无效。");
  }
  return { name: String(data.name).trim(), instructions: String(data.instructions).trim(), modelReference: String(data.modelReference), expectedRevision: data.expectedRevision, skillReferences: data.skillReferences };
}

/** SaaS 无工具 Agent 配置与固定版本，避免开放依赖全局技能目录的本机工作台服务。 */
export class OrganizationAgentsService {
  constructor(private readonly profiles: AgentProfileRepository, private readonly versions: AgentVersionRepository,
    private readonly operations: OrganizationOperationsService, private readonly models: OrganizationModelConnectionsRepository, private readonly storage: SopDatabase, private readonly skills?: OrganizationSkillsService) {}
  async list(): Promise<OrganizationAgentProfile[]> { this.operations.require("agent.read"); return (await this.profiles.list()).slice(0, 100); }
  listVersions(id: string) { this.operations.require("agent.read"); return this.versions.list(id).slice(0, 100); }
  async save(value: unknown, id?: string): Promise<OrganizationAgentProfile> {
    this.operations.require("agent.edit"); const input = parse(value); const identifier = id ?? randomUUID();
    this.models.forUse(input.modelReference);
    if (input.skillReferences !== undefined && !this.skills) throw new OrganizationSessionError(403, "AGENT_CAPABILITY_NOT_ISOLATED", "技能未启用。");
    const bindings = this.skills?.bind(input.skillReferences) ?? [];
    assertOrganizationAgentContext([input.instructions, ...(this.skills?.assertUse(bindings) ?? [])]);
    if (id && (!Number.isSafeInteger(input.expectedRevision) || Number(input.expectedRevision) < 0) || !id && input.expectedRevision !== undefined) throw new OrganizationSessionError(400, "AGENT_INPUT_INVALID", "Agent revision 无效。");
    let saved!: ReturnType<typeof normalizeAgentProfile>;
    await this.profiles.update((profiles) => this.operations.mutate({ type: "agent", id: identifier }, id ? "agent.update" : "agent.create", () => {
      this.models.forUse(input.modelReference);
      this.skills?.assertUse(bindings);
      const current = profiles.find((profile) => profile.id === identifier);
      if (id && !current) throw new OrganizationSessionError(404, "AGENT_NOT_FOUND", "Agent 不存在。");
      if (current && current.revision !== input.expectedRevision) throw new OrganizationSessionError(409, "AGENT_REVISION_CONFLICT", "Agent 已变化，请重新读取。");
      if (!id && profiles.length >= 100) throw new OrganizationSessionError(429, "AGENT_STORAGE_LIMIT", "组织 Agent 数量已达上限。");
      saved = normalizeAgentProfile({ id: identifier, name: input.name, systemPrompt: input.instructions, description: "", skillIds: bindings.map((binding) => binding.skillId), skills: bindings,
        configuration: normalizeAgentConfiguration({ modelId: input.modelReference, allowedToolIds: [] }), revision: (current?.revision ?? -1) + 1,
        createdAt: current?.createdAt ?? Date.now(), updatedAt: Date.now() });
      return [saved, ...profiles.filter((profile) => profile.id !== identifier)];
    }, "agent.edit"));
    return saved;
  }
  async publish(id: string, value: unknown) {
    const actor = this.operations.require("agent.publish");
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => key !== "expectedRevision")) throw new OrganizationSessionError(400, "AGENT_INPUT_INVALID", "发布参数无效。");
    const revision = (value as { expectedRevision?: unknown }).expectedRevision;
    if (!Number.isSafeInteger(revision) || Number(revision) < 0) throw new OrganizationSessionError(400, "AGENT_INPUT_INVALID", "Agent revision 无效。");
    const profile = (await this.profiles.list()).find((profile) => profile.id === id);
    if (!profile) throw new OrganizationSessionError(404, "AGENT_NOT_FOUND", "Agent 不存在。");
    const config = normalizeAgentConfiguration(profile.configuration);
    if (config.allowedToolIds.length || !config.modelId) throw new OrganizationSessionError(403, "AGENT_CAPABILITY_NOT_ISOLATED", "Agent 包含未隔离能力。");
    if (profile.skills.length && !this.skills) throw new OrganizationSessionError(403, "AGENT_CAPABILITY_NOT_ISOLATED", "技能未启用。");
    assertOrganizationAgentContext([profile.systemPrompt, ...(this.skills?.assertUse(profile.skills) ?? [])]);
    const snapshot = { agentProfileId: id, name: profile.name, description: profile.description, instructions: [profile.systemPrompt], modelId: config.modelId,
      toolPolicy: { allowedToolIds: [] }, skillPolicy: { bindings: profile.skills }, outputSchema: config.outputSchema };
    const contentHash = await createContentHash(snapshot);
    return this.operations.mutate({ type: "agent", id }, "agent.publish", () => this.storage.database.transaction(() => {
      const scope = this.storage.tenantScope();
      const row = this.storage.database.prepare("select revision from agent_profiles where issuer=? and tenant_id=? and id=?").get(scope.issuer, scope.tenantId, id) as { revision: number } | undefined;
      if (!row || row.revision !== revision || profile.revision !== revision) throw new OrganizationSessionError(409, "AGENT_REVISION_CONFLICT", "Agent 已变化，请重新读取。");
      this.models.forUse(config.modelId!);
      this.skills?.assertUse(profile.skills);
      const count = this.storage.database.prepare("select count(*) as n from agent_versions where issuer=? and tenant_id=?").get(scope.issuer, scope.tenantId) as { n: number };
      if (count.n >= 1000) throw new OrganizationSessionError(429, "AGENT_STORAGE_LIMIT", "Agent 历史版本已达上限。");
      return this.versions.publish({ ...snapshot, contentHash, createdBy: actor!.subject, releaseNotes: "", createdAt: Date.now() });
    })(), "agent.publish");
  }
}
