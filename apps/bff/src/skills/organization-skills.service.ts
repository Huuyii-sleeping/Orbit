import type { OrganizationSkillTransition } from "@orbit/runtime-contracts";
import { OrganizationSkillLifecycleRepository } from "./organization-skill-lifecycle.repository.js";
import type { AgentVersionSkillBinding } from "@orbit/workflow-core";
import { OrganizationSkillsRepository } from "./organization-skills.repository.js";
import { OrganizationOperationsService } from "../identity/organization-operations.service.js";
import { OrganizationSkillError, validateOrganizationSkillPackage } from "./organization-skill-package.js";

/** 产品权限与固定技能绑定；模型只接收已核验的纯文本，不装配任何工具。 */
export class OrganizationSkillsService {
  constructor(private readonly repository: OrganizationSkillsRepository, private readonly operations: OrganizationOperationsService, private readonly enabled = false, private readonly lifecycle?: OrganizationSkillLifecycleRepository) {}
  private requireEnabled() { if (!this.enabled) throw new OrganizationSkillError(403, "SKILL_ACCESS_DISABLED", "组织技能尚未启用。"); }
  list(input: { scope?: unknown; limit?: unknown; cursor?: unknown }) { this.requireEnabled(); this.operations.require("skill.read"); return this.repository.list(input); }
  get(reference: string) { this.requireEnabled(); this.operations.require("skill.read"); return this.repository.get(reference); }
  download(reference: string) { this.requireEnabled(); this.operations.require("skill.read"); return this.repository.read(reference).package; }
  upload(input: unknown) {
    this.requireEnabled(); this.operations.require("skill.edit");
    const { manifest } = validateOrganizationSkillPackage(input);
    return this.operations.mutate({ type: "skill", id: `${manifest.id}@${manifest.version}` }, "skill.upload", () => this.repository.upload(input), "skill.edit");
  }
  publish(reference: string, input: unknown) {
    this.requireEnabled(); this.operations.require("skill.publish");
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => key !== "packageSha256")
      || typeof (input as { packageSha256?: unknown }).packageSha256 !== "string"
      || !/^[a-f0-9]{64}$/.test((input as { packageSha256: string }).packageSha256)) throw new OrganizationSkillError(400, "SKILL_INPUT_INVALID");
    return this.operations.mutate({ type: "skill", id: reference }, "skill.publish", () => this.repository.publish(reference, (input as { packageSha256: string }).packageSha256), "skill.publish");
  }
  references(reference: string) {
    this.requireEnabled(); this.operations.require("skill.read");
    if (!this.lifecycle) throw new OrganizationSkillError(503, "SKILL_LIFECYCLE_UNAVAILABLE");
    return this.lifecycle.references(reference);
  }
  transition(reference: string, action: OrganizationSkillTransition, input: unknown) {
    this.requireEnabled(); this.operations.require("skill.publish");
    if (!this.lifecycle) throw new OrganizationSkillError(503, "SKILL_LIFECYCLE_UNAVAILABLE");
    if (!["disable", "restore", "withdraw", "reclaim"].includes(action) || !input || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).some((key) => key !== "expectedRevision") || !Number.isSafeInteger((input as { expectedRevision?: unknown }).expectedRevision)
      || Number((input as { expectedRevision?: unknown }).expectedRevision) < 0) throw new OrganizationSkillError(400, "SKILL_INPUT_INVALID");
    return this.operations.mutate({ type: "skill", id: reference }, `skill.${action}`, () => this.lifecycle!.transition(reference, action, (input as { expectedRevision: number }).expectedRevision), "skill.publish");
  }
  /** 用户编辑 Agent 时只提交引用，版本/哈希/来源由服务端解析并固定。 */
  bind(value: unknown): AgentVersionSkillBinding[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 4 || value.some((item) => typeof item !== "string") || new Set(value).size !== value.length) throw new OrganizationSkillError(400, "SKILL_BINDINGS_INVALID");
    if (!value.length) return [];
    this.requireEnabled(); this.operations.require("skill.use");
    return value.map((reference) => {
      const { summary } = this.repository.read(reference);
      if (summary.state !== "active") throw new OrganizationSkillError(409, "SKILL_UNAVAILABLE_FOR_USE", "技能已停用或撤回。");
      if (!summary.published) throw new OrganizationSkillError(409, "SKILL_NOT_PUBLISHED", "技能未发布。");
      return { skillId: summary.reference, version: summary.version, packageSha256: summary.packageSha256,
        sourceType: summary.scope === "public" ? "builtin" : "custom", registrySource: summary.scope === "public" ? "official" : "private" };
    });
  }
  /** 内部会话回调没有浏览器角色上下文：仅解析已固定并通过当前组织归属校验的版本。 */
  instructions(bindings: readonly AgentVersionSkillBinding[]) {
    if (!bindings.length) return [];
    this.requireEnabled();
    if (bindings.length > 4) throw new OrganizationSkillError(400, "SKILL_BINDINGS_INVALID");
    const instructions = bindings.map((binding) => {
      const resolved = this.repository.read(binding.skillId); const { summary } = resolved;
      if (summary.state !== "active") throw new OrganizationSkillError(409, "SKILL_UNAVAILABLE_FOR_USE", "技能已停用或撤回。");
      if (!summary.published || summary.version !== binding.version || summary.packageSha256 !== binding.packageSha256
        || binding.sourceType !== (summary.scope === "public" ? "builtin" : "custom") || binding.registrySource !== (summary.scope === "public" ? "official" : "private")) throw new OrganizationSkillError(403, "SKILL_BINDING_INVALID");
      const content = resolved.package.files.filter((file) => file.path !== "skill.json" && file.path !== "permissions.json")
        .map((file) => `File: ${file.path}\n${file.content}`).join("\n\n");
      return `Instruction-only skill ${summary.reference}@${summary.version} (${summary.packageSha256}). No tool permissions are granted.\n${content}`;
    });
    if (Buffer.byteLength(instructions.join("\n\n")) > 3500) throw new OrganizationSkillError(413, "SKILL_CONTEXT_LIMIT", "技能内容超过聊天上下文预算，请精简技能。");
    return instructions;
  }
  /** 发布与新建会话属于用户动作，必须单独有使用权限；已有会话读取不要求模型调用权限。 */
  assertUse(bindings: readonly AgentVersionSkillBinding[]) {
    if (bindings.length) this.operations.require("skill.use");
    return this.instructions(bindings);
  }
}
