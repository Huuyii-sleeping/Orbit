import type Database from "better-sqlite3";

/** 每次模型尝试独立记账；预留、并发准入和用量结算都由 SQLite 原子完成。 */
export function migrateModelInvocations(database: Database.Database): void {
  database.transaction(() => {
    database.exec(`create table organization_model_invocations (
      issuer text not null, tenant_id text not null, id text not null, subject text not null,
      reference text not null, run_id text not null, node_id text not null,
      day text not null, created_at integer not null, expires_at integer not null,
      input_tokens integer, output_tokens integer, charged_tokens integer not null,
      completion_json text, primary key (issuer, tenant_id, id),
      foreign key (issuer, tenant_id, reference) references organization_model_revisions(issuer, tenant_id, reference),
      check (issuer <> '' and tenant_id <> ''), check (charged_tokens >= 0),
      check (input_tokens is null or input_tokens >= 0), check (output_tokens is null or output_tokens >= 0)
    );
    create index model_invocations_day on organization_model_invocations(issuer, tenant_id, day);
    create index model_invocations_time on organization_model_invocations(created_at);
    create index model_invocations_active on organization_model_invocations(expires_at) where completion_json is null;
    create trigger model_invocations_immutable before update on organization_model_invocations
      when old.completion_json is not null or new.issuer <> old.issuer or new.tenant_id <> old.tenant_id
        or new.id <> old.id or new.subject <> old.subject or new.reference <> old.reference
        or new.run_id <> old.run_id or new.node_id <> old.node_id or new.day <> old.day
        or new.created_at <> old.created_at or new.expires_at <> old.expires_at
      begin select raise(abort, 'model invocation identity and settlement are immutable'); end;
    `);
    database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(11, Date.now());
  })();
}
