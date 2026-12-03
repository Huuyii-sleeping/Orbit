import { userInfo, hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { currentServiceTenant } from "@orbit/service-auth";
import type { OrganizationSkillVersion, OrganizationSkillTransition } from "@orbit/runtime-contracts";
import { SopDatabase } from "../storage/sop-database.js";
import { OrganizationSkillsRepository } from "./organization-skills.repository.js";
import { OrganizationSkillLifecycleRepository } from "./organization-skill-lifecycle.repository.js";
import { OrganizationSkillError } from "./organization-skill-package.js";

/** 仅部署维护进程装配；文件系统权限是平台边界，不接受 Cookie、组织角色或自报 actor。 */
export class PlatformSkillsService {
  private readonly skills: OrganizationSkillsRepository;
  private readonly lifecycle: OrganizationSkillLifecycleRepository;
  constructor(private readonly storage: SopDatabase) {
    this.skills = new OrganizationSkillsRepository(storage);
    this.lifecycle = new OrganizationSkillLifecycleRepository(storage, this.skills);
  }
  private requirePlatform() {
    if (this.storage.isTenantScoped || currentServiceTenant()) throw new OrganizationSkillError(403, "SKILL_PLATFORM_ONLY");
  }
  importPackage(input: unknown) {
    this.requirePlatform();
    return this.storage.database.transaction(() => {
      const result = this.skills.importPublic(input);
      this.audit("import", result); return result;
    }).immediate();
  }
  list(cursor = "") { this.requirePlatform(); return this.skills.listPublic(cursor); }
  references(reference: string) { this.requirePlatform(); return this.lifecycle.referencesPublic(reference); }
  get(reference: string) { this.requirePlatform(); return this.skills.getPublic(reference); }
  transition(reference: string, action: OrganizationSkillTransition, expectedRevision: number) {
    this.requirePlatform();
    if (!["disable", "restore", "withdraw", "reclaim"].includes(action) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new OrganizationSkillError(400, "SKILL_INPUT_INVALID");
    return this.storage.database.transaction(() => {
      const before = this.skills.getPublic(reference);
      const result = this.lifecycle.transitionPublic(reference, action, expectedRevision);
      this.audit(action, result, before.state); return result;
    }).immediate();
  }
  listAudit(limit = 50) {
    this.requirePlatform();
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new OrganizationSkillError(400, "SKILL_INPUT_INVALID");
    return this.storage.database.prepare("select * from platform_skill_audit order by created_at desc,id limit ?").all(limit);
  }
  private audit(action: string, result: OrganizationSkillVersion, before?: string) {
    const user = userInfo(); const actor = `${hostname()}:${user.username}:${user.uid}`;
    this.storage.database.prepare("insert into platform_skill_audit values(?,?,?,?,?,?,?,?,?)").run(randomUUID(), actor, action, result.reference,
      result.packageSha256, before ?? null, result.state, result.revision, Date.now());
  }
}
