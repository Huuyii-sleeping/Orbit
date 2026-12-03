import type Database from "better-sqlite3";

/** 保留版本身份，允许有审计的生命周期变更；回收正文后不复用引用或同名版本。 */
export function migrateSkillLifecycle(database: Database.Database) {
  database.transaction(() => {
    database.exec(`
      drop trigger organization_skill_immutable;
      drop trigger organization_skill_no_delete;
      drop index organization_skill_catalog;
      alter table organization_skill_versions rename to organization_skill_versions_legacy;
      create table organization_skill_versions (
        issuer text not null, tenant_id text not null, reference text not null,
        skill_id text not null, version text not null, name text not null,
        package_sha256 text not null, package_json text not null, bytes integer not null,
        created_by text not null, created_at integer not null, published_at integer,
        state text not null default 'active' check(state in ('active','disabled','withdrawn','reclaimed')),
        revision integer not null default 0 check(revision>=0),
        primary key(issuer,tenant_id,reference), unique(issuer,tenant_id,skill_id,version),
        check ((issuer='')=(tenant_id='')), check(length(package_sha256)=64),
        check((state='reclaimed' and bytes=0 and package_json='{}') or (state<>'reclaimed' and bytes>0 and bytes<=65536))
      );
      insert into organization_skill_versions
        (issuer,tenant_id,reference,skill_id,version,name,package_sha256,package_json,bytes,created_by,created_at,published_at)
        select issuer,tenant_id,reference,skill_id,version,name,package_sha256,package_json,bytes,created_by,created_at,published_at from organization_skill_versions_legacy;
      drop table organization_skill_versions_legacy;
      create index organization_skill_catalog on organization_skill_versions(issuer,tenant_id,reference);
      create trigger organization_skill_immutable before update on organization_skill_versions
        when new.issuer<>old.issuer or new.tenant_id<>old.tenant_id or new.reference<>old.reference
          or new.skill_id<>old.skill_id or new.version<>old.version or new.name<>old.name
          or new.package_sha256<>old.package_sha256 or new.created_by<>old.created_by or new.created_at<>old.created_at
          or (old.published_at is not null and new.published_at is not old.published_at)
          or (new.published_at is not null and new.published_at<new.created_at)
          or new.revision<>old.revision+1
          or (old.state='reclaimed')
          or (old.state='withdrawn' and new.state not in ('withdrawn','reclaimed'))
          or (old.state='active' and new.state='reclaimed')
          or ((new.package_json<>old.package_json or new.bytes<>old.bytes) and new.state<>'reclaimed')
        begin select raise(abort,'skill version identity or transition is immutable'); end;
      create trigger organization_skill_reclaim_references before update on organization_skill_versions
        when new.state='reclaimed' and (
          exists(select 1 from agent_profiles p, json_each(p.profile_json,'$.skills') b
            where p.issuer=old.issuer and p.tenant_id=old.tenant_id and json_extract(b.value,'$.skillId')=old.reference)
          or exists(select 1 from agent_versions v, json_each(v.snapshot_json,'$.skillPolicy.bindings') b
            where v.issuer=old.issuer and v.tenant_id=old.tenant_id and json_extract(b.value,'$.skillId')=old.reference))
        begin select raise(abort,'skill is referenced'); end;
      create trigger organization_skill_no_delete before delete on organization_skill_versions
        begin select raise(abort,'skill version identity is immutable'); end;
    `);
    database.prepare("insert into schema_migrations(version,applied_at) values (?,?)").run(16, Date.now());
  })();
}
