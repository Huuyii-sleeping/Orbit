import { currentServiceTenant, requireServiceTenant } from "@orbit/service-auth";
import type { OrganizationSkillReferences, OrganizationSkillTransition } from "@orbit/runtime-contracts";
import { SopDatabase } from "../storage/sop-database.js";
import { OrganizationSkillsRepository } from "./organization-skills.repository.js";
import { OrganizationSkillError } from "./organization-skill-package.js";

/** 生命周期与引用检查共享 SQLite 写事务，避免检查后发生新绑定。 */
export class OrganizationSkillLifecycleRepository {
  constructor(private readonly storage: SopDatabase, private readonly skills: OrganizationSkillsRepository) {}
  references(reference: string): OrganizationSkillReferences { this.skills.get(reference); return this.findReferences(reference, false); }
  private findReferences(reference: string, platform: boolean): OrganizationSkillReferences {
    const { issuer, tenantId } = platform ? { issuer: "", tenantId: "" } : requireServiceTenant();
    const scope = "(?=1 or (issuer=? and tenant_id=?))";
    const profileFilter = `${scope} and exists(select 1 from json_each(p.profile_json,'$.skills') b where json_extract(b.value,'$.skillId')=?)`;
    const versionFilter = `${scope} and exists(select 1 from json_each(v.snapshot_json,'$.skillPolicy.bindings') b where json_extract(b.value,'$.skillId')=?)`;
    const args = [platform ? 1 : 0, issuer, tenantId, reference];
    const profiles = this.storage.database.prepare(`select id,revision from agent_profiles p where ${profileFilter} order by id limit 100`)
      .all(...args) as OrganizationSkillReferences["profiles"];
    const versions = this.storage.database.prepare(`select id,agent_profile_id as agentProfileId,version from agent_versions v where ${versionFilter} order by id limit 100`)
      .all(...args) as OrganizationSkillReferences["versions"];
    const countProfiles = this.storage.database.prepare(`select count(*) as n from agent_profiles p where ${profileFilter}`).get(...args) as { n: number };
    const countVersions = this.storage.database.prepare(`select count(*) as n from agent_versions v where ${versionFilter}`).get(...args) as { n: number };
    return { profiles, versions, totalProfiles: countProfiles.n, totalVersions: countVersions.n };
  }
  referencesPublic(reference: string) {
    if (this.storage.isTenantScoped || currentServiceTenant()) throw new OrganizationSkillError(403, "SKILL_PLATFORM_ONLY");
    this.skills.getPublic(reference); return this.findReferences(reference, true);
  }

  transitionPublic(reference: string, action: OrganizationSkillTransition, expectedRevision: number) {
    if (this.storage.isTenantScoped || currentServiceTenant()) throw new OrganizationSkillError(403, "SKILL_PLATFORM_ONLY");
    return this.change(reference, action, expectedRevision, true);
  }
  transition(reference: string, action: OrganizationSkillTransition, expectedRevision: number) { return this.change(reference, action, expectedRevision, false); }
  private change(reference: string, action: OrganizationSkillTransition, expectedRevision: number, platform: boolean) {
    return this.storage.database.transaction(() => {
      const current = platform ? this.skills.getPublic(reference) : this.skills.get(reference);
      if (!platform && current.scope === "public") throw new OrganizationSkillError(403, "SKILL_PLATFORM_ONLY", "公共技能仅由平台维护。");
      if (current.revision !== expectedRevision) throw new OrganizationSkillError(409, "SKILL_REVISION_CONFLICT", "技能状态已改变，请重新读取。");
      const target = { disable: "disabled", restore: "active", withdraw: "withdrawn", reclaim: "reclaimed" }[action];
      if (current.state === "reclaimed" || current.state === "withdrawn" && action !== "reclaim"
        || action === "restore" && current.state !== "disabled" || action === "disable" && current.state !== "active"
        || action === "reclaim" && current.state === "active") throw new OrganizationSkillError(409, "SKILL_STATE_CONFLICT", "当前技能状态不支持此操作。");
      if (action === "reclaim") {
        const refs = this.findReferences(reference, platform);
        if (refs.totalProfiles || refs.totalVersions) throw new OrganizationSkillError(409, "SKILL_REFERENCED", "技能仍被 Agent 草稿或历史版本引用，不能回收。");
      }
      const { issuer, tenantId } = platform ? { issuer: "", tenantId: "" } : requireServiceTenant();
      this.storage.database.prepare(`update organization_skill_versions set state=?,revision=revision+1,
        package_json=case when ?='reclaimed' then '{}' else package_json end,
        bytes=case when ?='reclaimed' then 0 else bytes end where issuer=? and tenant_id=? and reference=?`)
        .run(target, target, target, issuer, tenantId, reference);
      return platform ? this.skills.getPublic(reference) : this.skills.get(reference);
    }).immediate();
  }
}
