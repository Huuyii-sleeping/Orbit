import type Database from "better-sqlite3";

/** 说明型技能内容留在 SQLite 中；组织复合键、不可覆盖版本、平台公共命名空间。 */
export function migrateOrganizationSkills(database: Database.Database) {
  database.transaction(() => {
    database.exec(`create table organization_skill_versions (
      issuer text not null, tenant_id text not null, reference text not null,
      skill_id text not null, version text not null, name text not null,
      package_sha256 text not null, package_json text not null, bytes integer not null,
      created_by text not null, created_at integer not null, published_at integer,
      primary key(issuer,tenant_id,reference), unique(issuer,tenant_id,skill_id,version),
      check ((issuer='')=(tenant_id='')), check(bytes>0 and bytes<=65536),
      check(length(package_sha256)=64)
    );
    create index organization_skill_catalog on organization_skill_versions(issuer,tenant_id,reference);
    create trigger organization_skill_immutable before update on organization_skill_versions
      when new.issuer<>old.issuer or new.tenant_id<>old.tenant_id or new.reference<>old.reference
        or new.skill_id<>old.skill_id or new.version<>old.version or new.name<>old.name
        or new.package_sha256<>old.package_sha256 or new.package_json<>old.package_json or new.bytes<>old.bytes
        or new.created_by<>old.created_by or new.created_at<>old.created_at
        or (old.published_at is not null and new.published_at is not old.published_at)
        or (new.published_at is not null and new.published_at<new.created_at)
      begin select raise(abort,'skill version is immutable'); end;
    create trigger organization_skill_no_delete before delete on organization_skill_versions
      begin select raise(abort,'skill version is immutable'); end;`);
    database.prepare("insert into schema_migrations(version,applied_at) values (?,?)").run(14, Date.now());
  })();
}
