import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { SopDatabase } from "../../../src/storage/sop-database.js";
import { OrganizationOperationsService } from "../../../src/identity/organization-operations.service.js";
import { runWithOrganizationAuthorization } from "../../../src/identity/organization-authorization.js";
import { verifiedIdentityFromClaims } from "../../../src/identity/organization-claims.js";
import { OrganizationSkillLifecycleRepository } from "../../../src/skills/organization-skill-lifecycle.repository.js";
import { OrganizationSkillsRepository } from "../../../src/skills/organization-skills.repository.js";
import { SqliteAgentVersionRepository } from "../../../src/agents/sqlite-agent-version.repository.js";
import { OrganizationSkillsService } from "../../../src/skills/organization-skills.service.js";

const databases: SopDatabase[] = [];
afterEach(() => databases.splice(0).forEach((db) => db.onModuleDestroy()));
const as = <T>(roles: string[], operation: () => T, tenant = "alpha") => runWithOrganizationAuthorization(verifiedIdentityFromClaims({
  iss: "https://id.example", sub: "alice", organization: { org: { id: tenant } }, orbit_org_roles: { [tenant]: roles },
}), operation);
const pkg = { files: [{ path: "SKILL.md", content: "---\nname: guide\ndescription: Guide\n---\nBe clear." },
  { path: "skill.json", content: JSON.stringify({ id: "guide", name: "Guide", version: "1.0.0" }) }] };
function fixture() {
  const db = new SopDatabase({ sopDatabasePath: ":memory:", requireTenantContext: true }); databases.push(db);
  const repository = new OrganizationSkillsRepository(db);
  const service = new OrganizationSkillsService(repository, new OrganizationOperationsService(db), true, new OrganizationSkillLifecycleRepository(db, repository));
  return { db, repository, service };
}
describe("组织技能生命周期", () => {
  it("停用/恢复/撤回具有修订保护，权限分离，撤回不可恢复或再次发布", () => {
    const { service } = fixture();
    as(["admin"], () => {
      const one = service.upload(pkg); service.publish(one.reference, { packageSha256: one.packageSha256 });
      const original = service.get(one.reference); const bindings = service.bind([one.reference]);
      const disabled = service.transition(one.reference, "disable", { expectedRevision: original.revision });
      expect(disabled).toMatchObject({ state: "disabled", revision: original.revision + 1 });
      expect(() => service.bind([one.reference])).toThrowError(expect.objectContaining({ code: "SKILL_UNAVAILABLE_FOR_USE" }));
      expect(() => service.instructions(bindings)).toThrowError(expect.objectContaining({ code: "SKILL_UNAVAILABLE_FOR_USE" }));
      expect(service.download(one.reference).files).toEqual(expect.arrayContaining(pkg.files));
      expect(() => service.transition(one.reference, "restore", { expectedRevision: original.revision })).toThrowError(expect.objectContaining({ statusCode: 409 }));
      const restored = service.transition(one.reference, "restore", { expectedRevision: disabled.revision });
      expect(service.instructions(bindings).join("\n")).toContain("Be clear.");
      const withdrawn = service.transition(one.reference, "withdraw", { expectedRevision: restored.revision });
      expect(withdrawn.state).toBe("withdrawn");
      expect(() => service.transition(one.reference, "restore", { expectedRevision: withdrawn.revision })).toThrowError(expect.objectContaining({ code: "SKILL_STATE_CONFLICT" }));
      expect(() => service.publish(one.reference, { packageSha256: one.packageSha256 })).toThrowError(expect.objectContaining({ code: "SKILL_UNAVAILABLE_FOR_USE" }));
      expect(service.get(one.reference).packageSha256).toBe(one.packageSha256);
    });
    const one = as(["editor"], () => service.upload({ ...pkg, files: pkg.files.map(f => ({ ...f, content: f.content.replace("1.0.0", "2.0.0") })) }));
    expect(() => as(["editor"], () => service.transition(one.reference, "withdraw", { expectedRevision: 0 }))).toThrowError(expect.objectContaining({ code: "PERMISSION_DENIED" }));
    expect(() => as(["admin"], () => service.transition(one.reference, "withdraw", { expectedRevision: 0 }), "beta")).toThrowError(expect.objectContaining({ code: "SKILL_NOT_FOUND" }));
  });
  it("未引用正文可回收并释放字节额度，保留身份墓碑且相同版本不能重新上传", () => {
    const { service, db } = fixture();
    as(["admin"], () => {
      const one = service.upload(pkg);
      expect(() => service.transition(one.reference, "reclaim", { expectedRevision: 0 })).toThrowError(expect.objectContaining({ code: "SKILL_STATE_CONFLICT" }));
      const disabled = service.transition(one.reference, "disable", { expectedRevision: 0 });
      const reclaimed = service.transition(one.reference, "reclaim", { expectedRevision: disabled.revision });
      expect(reclaimed).toMatchObject({ state: "reclaimed", bytes: 0, packageSha256: one.packageSha256 });
      expect(() => service.download(one.reference)).toThrowError(expect.objectContaining({ statusCode: 410 }));
      expect(() => service.upload(pkg)).toThrowError(expect.objectContaining({ code: "SKILL_VERSION_RECLAIMED" }));
      expect(() => service.transition(one.reference, "restore", { expectedRevision: reclaimed.revision })).toThrow();
      expect(db.database.prepare("select package_json,bytes from organization_skill_versions where reference=?").get(one.reference)).toEqual({ package_json: "{}", bytes: 0 });
    });
  });
  it("回收释放有效版本数量额度，但保留同名版本墓碑防止覆盖", () => {
    const { service, db } = fixture();
    as(["admin"], () => {
      const one = service.upload(pkg);
      const row = db.database.prepare("select * from organization_skill_versions where reference=?").get(one.reference) as Record<string, unknown>;
      const insert = db.database.prepare(`insert into organization_skill_versions(${Object.keys(row).join(",")}) values (${Object.keys(row).map(() => "?").join(",")})`);
      db.database.transaction(() => { for (let n=0;n<999;n++) insert.run(...Object.values({ ...row, reference: `org-skill:${randomUUID()}`, version: `0.0.${n}` })); })();
      const next = { files: pkg.files.map(f => ({ ...f, content: f.content.replace("1.0.0", "2.0.0") })) };
      expect(() => service.upload(next)).toThrowError(expect.objectContaining({ code: "SKILL_STORAGE_LIMIT" }));
      const disabled = service.transition(one.reference, "disable", { expectedRevision: 0 });
      service.transition(one.reference, "reclaim", { expectedRevision: disabled.revision });
      expect(service.upload(next).state).toBe("active");
      expect(() => service.upload(pkg)).toThrowError(expect.objectContaining({ code: "SKILL_VERSION_RECLAIMED" }));
    });
  });
  it("引用检查包含当前组织的草稿和历史发布版本；审计失败回滚状态与正文", () => {
    const { service, db } = fixture();
    as(["admin"], () => {
      const one = service.upload(pkg); service.publish(one.reference, { packageSha256: one.packageSha256 });
      const bindings = service.bind([one.reference]);
      db.database.prepare("insert into agent_profiles values(?,?,?,?,?,?,?)").run("https://id.example", "alpha", "agent", 0, JSON.stringify({ skills: bindings }), 1, 1);
      expect(service.references(one.reference)).toMatchObject({ profiles: [{ id: "agent", revision: 0 }], versions: [], totalProfiles: 1, totalVersions: 0 });
      const version = new SqliteAgentVersionRepository(db).publish({ agentProfileId: "agent", name: "agent", description: "", instructions: ["Be helpful"],
        contentHash: "hash", toolPolicy: { allowedToolIds: [] }, skillPolicy: { bindings }, outputSchema: { type: "string" }, createdBy: "alice", releaseNotes: "", createdAt: 1 });
      expect(service.references(one.reference)).toMatchObject({ totalVersions: 1, versions: [{ id: version.id, agentProfileId: "agent", version: 1 }] });
      const disabled = service.transition(one.reference, "disable", { expectedRevision: service.get(one.reference).revision });
      expect(() => service.transition(one.reference, "reclaim", { expectedRevision: disabled.revision })).toThrowError(expect.objectContaining({ code: "SKILL_REFERENCED" }));
      db.database.prepare("delete from agent_profiles where id='agent'").run();
      // 历史发布版本仍是引用，草稿解除绑定也不能回收旧正文。
      expect(service.references(one.reference)).toMatchObject({ totalProfiles: 0, totalVersions: 1 });
      expect(() => service.transition(one.reference, "reclaim", { expectedRevision: disabled.revision })).toThrowError(expect.objectContaining({ code: "SKILL_REFERENCED" }));
      const spare = service.upload({ files: pkg.files.map(f => ({ ...f, content: f.content.replace("1.0.0", "2.0.0") })) });
      const spareDisabled = service.transition(spare.reference, "disable", { expectedRevision: 0 });
      db.database.exec("create trigger fail_lifecycle_audit before insert on organization_audit_events when new.phase='succeeded' begin select raise(abort,'audit unavailable'); end;");
      expect(() => service.transition(spare.reference, "reclaim", { expectedRevision: spareDisabled.revision })).toThrow();
      expect(service.get(spare.reference)).toMatchObject({ state: "disabled", bytes: spare.bytes, revision: spareDisabled.revision });
      expect(service.download(one.reference).files).toEqual(expect.arrayContaining(pkg.files));
    });
  });
});
