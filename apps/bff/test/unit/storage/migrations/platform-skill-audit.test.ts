import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { migrateOrganizationSkills } from "../../../../src/storage/migrations/organization-skills.js";
import { migrateSkillLifecycle } from "../../../../src/storage/migrations/skill-lifecycle.js";
import { migratePlatformSkillAudit } from "../../../../src/storage/migrations/platform-skill-audit.js";

describe("v17 公共治理迁移", () => {
  it("从 v16 保留公共内容、修订及历史绑定，并将回收保护扩展到所有组织", () => {
    const db = new Database(":memory:");
    try {
      db.exec(`create table schema_migrations(version integer primary key,applied_at integer);
        create table agent_profiles(issuer text,tenant_id text,profile_json text);
        create table agent_versions(issuer text,tenant_id text,snapshot_json text);`);
      migrateOrganizationSkills(db); migrateSkillLifecycle(db);
      db.prepare("insert into organization_skill_versions values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run("", "", "public-skill:old", "guide", "1.0.0", "Guide", "a".repeat(64), '{"files":[]}', 12, "platform", 1, 2, "disabled", 3);
      db.prepare("insert into agent_versions values(?,?,?)").run("https://id.example", "other-org", JSON.stringify({ skillPolicy: { bindings: [{ skillId: "public-skill:old" }] } }));
      migratePlatformSkillAudit(db);
      expect(db.prepare("select state,revision,package_json,published_at from organization_skill_versions").get())
        .toEqual({ state: "disabled", revision: 3, package_json: '{"files":[]}', published_at: 2 });
      expect(() => db.exec("update organization_skill_versions set state='reclaimed',revision=4,package_json='{}',bytes=0")).toThrow(/referenced/);
      db.prepare("insert into platform_skill_audit values(?,?,?,?,?,?,?,?,?)").run("a", "host:user:1000", "disable", "public-skill:old", "a".repeat(64), "active", "disabled", 3, 1);
      expect(() => db.exec("update platform_skill_audit set actor='spoofed'")).toThrow(/immutable/);
      expect(() => db.exec("delete from platform_skill_audit")).toThrow(/immutable/);
      expect(db.prepare("select max(version) as version from schema_migrations").get()).toEqual({ version: 17 });
    } finally { db.close(); }
  });
});
