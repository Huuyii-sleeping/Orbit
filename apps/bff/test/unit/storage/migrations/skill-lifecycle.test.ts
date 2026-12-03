import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { migrateOrganizationSkills } from "../../../../src/storage/migrations/organization-skills.js";
import { migrateSkillLifecycle } from "../../../../src/storage/migrations/skill-lifecycle.js";

// 使用旧技能表和发布记录验证升级；不只断言最新迁移号。
describe("v16 技能生命周期迁移", () => {
  it("保留旧版本正文/身份/发布时间，升级后限制身份覆盖与撤回恢复", () => {
    const db = new Database(":memory:");
    try {
      db.exec(`create table schema_migrations(version integer primary key,applied_at integer);
        create table agent_profiles(issuer text,tenant_id text,profile_json text);
        create table agent_versions(issuer text,tenant_id text,snapshot_json text);`);
      migrateOrganizationSkills(db);
      db.prepare("insert into organization_skill_versions values(?,?,?,?,?,?,?,?,?,?,?,?)")
        .run("https://id.example", "alpha", "org-skill:old", "guide", "1.0.0", "Guide", "a".repeat(64), '{"files":[]}', 12, "alice", 1, 2);
      migrateSkillLifecycle(db);
      expect(db.prepare("select state,revision,package_json,published_at from organization_skill_versions").get())
        .toEqual({ state: "active", revision: 0, package_json: '{"files":[]}', published_at: 2 });
      expect(() => db.exec("update organization_skill_versions set package_json='{}',revision=1")).toThrow();
      db.exec("update organization_skill_versions set state='withdrawn',revision=1");
      expect(() => db.exec("update organization_skill_versions set state='active',revision=2")).toThrow();
      expect(() => db.exec("delete from organization_skill_versions")).toThrow();
      expect(db.prepare("select max(version) as version from schema_migrations").get()).toEqual({ version: 16 });
    } finally { db.close(); }
  });
});
