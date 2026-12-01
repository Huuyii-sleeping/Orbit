import type Database from "better-sqlite3";

/** v12 只建立会话身份和可见性；消息与 Memory 仍需独立接入，软删除保留清理凭据。 */
export function migrateOrganizationSessions(database: Database.Database): void {
  database.transaction(() => {
    database.exec(`create table organization_sessions (
      issuer text not null, tenant_id text not null, id text not null,
      created_by text not null, visibility text not null default 'private', revision integer not null default 0,
      title text not null, agent_profile_id text not null, agent_version_id text not null,
      created_at integer not null, updated_at integer not null, deleted_at integer,
      primary key (issuer,tenant_id,id), check (issuer<>'' and tenant_id<>'' and created_by<>''),
      check (visibility in ('private','organization')), check (revision>=0),
      foreign key (issuer,tenant_id,agent_version_id) references agent_versions(issuer,tenant_id,id)
    );
    create index organization_sessions_visible on organization_sessions(issuer,tenant_id,created_by,visibility,id) where deleted_at is null;
    create trigger organization_session_version before insert on organization_sessions when not exists (
      select 1 from agent_versions where issuer=new.issuer and tenant_id=new.tenant_id
        and id=new.agent_version_id and agent_profile_id=new.agent_profile_id
    ) begin select raise(abort,'session Agent version must belong to the same organization/profile'); end;
    create trigger organization_session_identity_immutable before update on organization_sessions
      when new.issuer<>old.issuer or new.tenant_id<>old.tenant_id or new.id<>old.id or new.created_by<>old.created_by
        or new.agent_profile_id<>old.agent_profile_id or new.agent_version_id<>old.agent_version_id or new.created_at<>old.created_at
        or old.deleted_at is not null
      begin select raise(abort,'session identity and deletion are immutable'); end;
    `);
    database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(12, Date.now());
  })();
}
