import type Database from "better-sqlite3";

/** 平台维护独立审计，不将平台操作者伪装为组织成员。 */
export function migratePlatformSkillAudit(database: Database.Database) {
  database.transaction(() => {
    database.exec(`drop trigger organization_skill_reclaim_references;
    create trigger organization_skill_reclaim_references before update on organization_skill_versions
      when new.state='reclaimed' and (
        exists(select 1 from agent_profiles p, json_each(p.profile_json,'$.skills') b
          where (old.issuer='' or (p.issuer=old.issuer and p.tenant_id=old.tenant_id)) and json_extract(b.value,'$.skillId')=old.reference)
        or exists(select 1 from agent_versions v, json_each(v.snapshot_json,'$.skillPolicy.bindings') b
          where (old.issuer='' or (v.issuer=old.issuer and v.tenant_id=old.tenant_id)) and json_extract(b.value,'$.skillId')=old.reference))
      begin select raise(abort,'skill is referenced'); end;
    create table platform_skill_audit (
      id text primary key, actor text not null, action text not null, reference text not null,
      package_sha256 text not null, before_state text, after_state text not null, revision integer not null, created_at integer not null
    );
    create index platform_skill_audit_recent on platform_skill_audit(created_at desc,id);
    create trigger platform_skill_audit_no_update before update on platform_skill_audit begin select raise(abort,'platform skill audit is immutable'); end;
    create trigger platform_skill_audit_no_delete before delete on platform_skill_audit begin select raise(abort,'platform skill audit is immutable'); end;`);
    database.prepare("insert into schema_migrations(version,applied_at) values (?,?)").run(17, Date.now());
  })();
}
