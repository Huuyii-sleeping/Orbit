import type Database from "better-sqlite3";

/** v10：模型配置和固定凭据引用按组织保存；历史修订只追加，不保存凭据值。 */
export function migrateOrganizationModelConnections(database: Database.Database): void {
  database.transaction(() => {
    database.exec(`
      create table organization_model_connections (
        issuer text not null, tenant_id text not null, id text not null,
        revision integer not null check (revision > 0), reference text not null,
        deleted_at integer, primary key(issuer, tenant_id, id),
        check (issuer <> '' and tenant_id <> ''),
        foreign key(issuer, tenant_id, id, reference)
          references organization_model_revisions(issuer, tenant_id, connection_id, reference)
      );
      create table organization_model_revisions (
        issuer text not null, tenant_id text not null, connection_id text not null,
        reference text not null, revision integer not null check (revision > 0),
        config_json text not null, created_at integer not null,
        primary key(issuer, tenant_id, connection_id, reference),
        unique(issuer, tenant_id, reference), unique(issuer, tenant_id, connection_id, revision),
        check (issuer <> '' and tenant_id <> '')
      );
      create trigger organization_model_revision_immutable_update before update on organization_model_revisions
        begin select raise(abort, 'model revision is immutable'); end;
      create trigger organization_model_revision_immutable_delete before delete on organization_model_revisions
        begin select raise(abort, 'model revision is immutable'); end;
    `);
    database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(10, Date.now());
  })();
}
