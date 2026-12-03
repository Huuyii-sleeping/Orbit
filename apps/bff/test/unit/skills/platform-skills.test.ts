import { afterEach, describe, expect, it } from "vitest";
import { runWithServiceTenant } from "@orbit/service-auth";
import { SopDatabase } from "../../../src/storage/sop-database.js";
import { OrganizationSkillsService } from "../../../src/skills/organization-skills.service.js";
import { OrganizationSkillsRepository } from "../../../src/skills/organization-skills.repository.js";
import { OrganizationOperationsService } from "../../../src/identity/organization-operations.service.js";
import { PlatformSkillsService } from "../../../src/skills/platform-skills.service.js";
const dbs: SopDatabase[] = [];
afterEach(() => dbs.splice(0).forEach(db => db.onModuleDestroy()));
const pkg = { files: [{ path: "SKILL.md", content: "---\nname: guide\ndescription: Guide\n---\nBe helpful" }, { path: "skill.json", content: '{"id":"guide","name":"Guide","version":"1.0.0"}' }] };
function fixture(scoped = false) { const db = new SopDatabase({ sopDatabasePath: ":memory:", requireTenantContext: scoped }); dbs.push(db); return { db, service: new PlatformSkillsService(db) }; }
describe("平台公共技能治理", () => {
  it("系统 actor、不可变审计及成功审计失败回滚，与组织身份严格分离", () => {
    const { db, service } = fixture(); const one = service.importPackage(pkg);
    expect(service.listAudit()).toEqual([expect.objectContaining({ action: "import", reference: one.reference, actor: expect.stringMatching(/.+:.+:-?\d+$/) })]);
    const disabled = service.transition(one.reference, "disable", one.revision); expect(disabled.state).toBe("disabled");
    expect(() => db.database.exec("delete from platform_skill_audit")).toThrow();
    db.database.exec("create trigger fail_platform_audit before insert on platform_skill_audit begin select raise(abort,'audit unavailable'); end;");
    expect(() => service.transition(one.reference, "restore", disabled.revision)).toThrow();
    expect(service.get(one.reference).state).toBe("disabled");
    const other = structuredClone(pkg); other.files[1]!.content = '{"id":"guide","name":"Guide","version":"2.0.0"}';
    expect(() => service.importPackage(other)).toThrow(/audit unavailable/);
    expect(service.list().items).toHaveLength(1); expect(service.listAudit()).toHaveLength(2);
    expect(() => runWithServiceTenant({ issuer: "https://id.example", tenantId: "alpha", subject: "admin" }, () => service.get(one.reference))).toThrow();
    expect(() => fixture(true).service.importPackage(pkg)).toThrow();
  });
  it("公共正文回收检查所有组织历史绑定，不能只检查空平台命名空间", () => {
    const { db, service } = fixture(); const one = service.importPackage(pkg);
    db.database.prepare("insert into agent_profiles values(?,?,?,?,?,?,?)").run("https://id.example", "alpha", "a", 0, JSON.stringify({ skills: [{ skillId: one.reference }] }), 1, 1);
    const withdrawn = service.transition(one.reference, "withdraw", one.revision);
    expect(() => service.transition(one.reference, "reclaim", withdrawn.revision)).toThrowError(expect.objectContaining({ code: "SKILL_REFERENCED" }));
    expect(() => service.transition(one.reference, "restore", withdrawn.revision)).toThrow();
  });
});

describe("平台回收数据库防线", () => {
  it("跨组织历史引用在数据库层也阻止回收，无引用版本回收后保留墓碑和审计", () => {
    const { db, service } = fixture(); const one = service.importPackage(pkg);
    db.database.prepare("insert into agent_profiles values(?,?,?,?,?,?,?)").run("https://id.example", "beta", "a", 0, JSON.stringify({ skills: [] }), 1, 1);
    db.database.prepare(`insert into agent_versions(id,agent_profile_id,version,content_hash,name,description,snapshot_json,created_by,release_notes,created_at,issuer,tenant_id)
      values(?,?,?,?,?,?,?,?,?,?,?,?)`).run("historical", "a", 1, "h", "a", "", JSON.stringify({ skillPolicy: { bindings: [{ skillId: one.reference }] } }), "bob", "", 1, "https://id.example", "beta");
    const disabled = service.transition(one.reference, "disable", one.revision);
    expect(service.references(one.reference)).toMatchObject({ totalProfiles: 0, totalVersions: 1 });
    expect(() => db.database.prepare("update organization_skill_versions set state='reclaimed',package_json='{}',bytes=0,revision=revision+1 where reference=?").run(one.reference)).toThrow(/referenced/);
    expect(() => service.transition(one.reference, "reclaim", disabled.revision)).toThrowError(expect.objectContaining({ code: "SKILL_REFERENCED" }));
    const next = structuredClone(pkg); next.files[1]!.content = '{"id":"guide","name":"Guide","version":"2.0.0"}';
    const two = service.importPackage(next); const withdrawn = service.transition(two.reference, "withdraw", two.revision);
    const tombstone = service.transition(two.reference, "reclaim", withdrawn.revision);
    expect(tombstone).toMatchObject({ state: "reclaimed", bytes: 0, packageSha256: two.packageSha256, reference: two.reference });
    expect(() => service.importPackage(next)).toThrowError(expect.objectContaining({ code: "SKILL_VERSION_RECLAIMED" }));
    expect(service.list().items).toHaveLength(2);
    expect(service.listAudit()).toContainEqual(expect.objectContaining({ action: "reclaim", before_state: "withdrawn", after_state: "reclaimed" }));
    expect(() => db.database.exec("update platform_skill_audit set actor='spoofed'")).toThrow();
  });
});

it("公共版本停用同时阻止多个组织新推理，摘要仍可读取，恢复后使用原哈希", () => {
  const { db, service } = fixture(); const one = service.importPackage(pkg);
  const reader = new OrganizationSkillsService(new OrganizationSkillsRepository(db), new OrganizationOperationsService(db), true);
  const binding = { skillId: one.reference, version: one.version, packageSha256: one.packageSha256, sourceType: "builtin" as const, registrySource: "official" as const };
  const as = <T>(tenantId: string, operation: () => T) => runWithServiceTenant({ issuer: "https://id.example", tenantId, subject: "member" }, operation);
  for (const org of ["alpha", "beta"]) expect(as(org, () => reader.instructions([binding])).join("\n")).toContain("Be helpful");
  const disabled = service.transition(one.reference, "disable", one.revision);
  for (const org of ["alpha", "beta"]) {
    expect(() => as(org, () => reader.instructions([binding]))).toThrowError(expect.objectContaining({ code: "SKILL_UNAVAILABLE_FOR_USE" }));
    expect(as(org, () => new OrganizationSkillsRepository(db).get(one.reference)).state).toBe("disabled");
  }
  service.transition(one.reference, "restore", disabled.revision);
  for (const org of ["alpha", "beta"]) expect(as(org, () => reader.instructions([binding])).join("\n")).toContain(one.packageSha256);
});
