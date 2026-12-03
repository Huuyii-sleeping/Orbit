import type Database from "better-sqlite3";

/** 固定保留期与持久化清理回执；删除/过期后的消息清理失败可在重启后继续重试。 */
export function migrateSessionRetention(database: Database.Database) {
  database.transaction(() => {
    database.exec(`alter table organization_sessions add column expires_at integer;
      alter table organization_sessions add column memory_cleaned_at integer;
      update organization_sessions set expires_at=created_at+2592000000;
      create index organization_sessions_cleanup on organization_sessions(memory_cleaned_at,expires_at,deleted_at);
      drop trigger organization_session_identity_immutable;
      create trigger organization_session_identity_immutable before update on organization_sessions
        when new.issuer<>old.issuer or new.tenant_id<>old.tenant_id or new.id<>old.id or new.created_by<>old.created_by
          or new.agent_profile_id<>old.agent_profile_id or new.agent_version_id<>old.agent_version_id or new.created_at<>old.created_at
          or new.expires_at<>old.expires_at or (old.deleted_at is not null and (
            new.deleted_at is not old.deleted_at or new.revision<>old.revision or new.visibility<>old.visibility or new.title<>old.title))
        begin select raise(abort,'session identity and deletion are immutable'); end;
    `);
    database.prepare("insert into schema_migrations(version,applied_at) values (?,?)").run(13, Date.now());
  })();
}
