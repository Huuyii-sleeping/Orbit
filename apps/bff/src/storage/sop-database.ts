import { migrateOrganizationModelConnections } from "./migrations/organization-model-connections.js";
import { migrateModelInvocations } from "./migrations/model-invocations.js";
import { migrateOrganizationSessions } from "./migrations/organization-sessions.js";
import { migratePlatformSkillAudit } from "./migrations/platform-skill-audit.js";
import { migrateSkillLifecycle } from "./migrations/skill-lifecycle.js";
import { migrateOrganizationSkills } from "./migrations/organization-skills.js";
import { migrateSessionRetention } from "./migrations/session-retention.js";
import { migrateOrganizationAuthorization } from "./migrations/organization-authorization.js";
import { reconcilePreviewSkillMigrations } from "./migrations/preview-skill-migrations.js";
import { replaceSopBackup } from "../sops/sop-backup.js";
import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { SopStorageError } from "../sops/sops.errors.js";
import type { SopStorageHealth } from "../sops/sops.types.js";
import { requireTenantContext } from "../identity/tenant-context.js";

export type SopDatabaseOptions = {
  sopDataRoot?: string;
  sopDatabasePath?: string;
  requireTenantContext?: boolean;
};

const latestMigrationVersion = 17;

function readPragmaValue(row: unknown, key: string): string {
  if (!row || typeof row !== "object") return "";
  return String((row as Record<string, unknown>)[key] ?? "");
}

/** SQLite 连接、WAL、迁移、完整性检查和备份恢复边界。 */
@Injectable()
export class SopDatabase implements OnModuleDestroy {
  readonly databasePath: string;
  readonly backupRoot: string;
  private connection: Database.Database;
  private restoring = false;

  constructor(private readonly options: SopDatabaseOptions = {}) {
    const dataRoot = options.sopDataRoot ?? join(process.cwd(), ".data", "sops");
    this.databasePath = options.sopDatabasePath ?? join(dataRoot, "workflows.sqlite");
    this.backupRoot = join(dataRoot, "backups");
    this.connection = this.open();
  }

  /** 返回已完成迁移且通过完整性检查的连接。 */
  get database(): Database.Database {
    return this.connection;
  }

  /** 显式部署边界；业务授权不能把 SaaS 中缺失上下文解释成本地调用。 */
  get isTenantScoped(): boolean { return this.options.requireTenantContext === true; }

  /** 当前产品数据归属；本地旧数据使用空命名空间，SaaS 必须来自已验证请求。 */
  tenantScope(): { issuer: string; tenantId: string } {
    if (!this.options.requireTenantContext) return { issuer: "", tenantId: "" };
    const { issuer, tenantId } = requireTenantContext();
    return { issuer, tenantId };
  }

  /** 返回 SQLite 健康信息。 */
  health(): SopStorageHealth {
    const journalRows = this.connection.pragma("journal_mode", { simple: false }) as Array<Record<string, unknown>>;
    const journalMode = readPragmaValue(journalRows[0], "journal_mode");
    const migration = this.connection.prepare("select coalesce(max(version), 0) as version from schema_migrations").get() as { version: number };
    return {
      ok: true,
      journalMode,
      databasePath: this.databasePath,
      migrationVersion: migration.version,
    };
  }

  /** 使用 SQLite 在线备份创建一致快照。 */
  async backup(label = "manual"): Promise<string> {
    if (this.options.requireTenantContext) throw new SopStorageError("共享 SaaS 数据库不支持租户请求执行整库备份。 ");
    if (this.databasePath === ":memory:") throw new SopStorageError("内存数据库不支持备份。 ");
    await mkdir(this.backupRoot, { recursive: true });
    const safeLabel = label.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 40) || "manual";
    const fileName = `${Date.now()}-${safeLabel}.sqlite`;
    const destination = join(this.backupRoot, fileName);
    await this.connection.backup(destination);
    return fileName;
  }

  /** 只允许从受控备份目录恢复，并使用临时文件原子替换数据库。 */
  async restore(fileName: string): Promise<void> {
    if (this.options.requireTenantContext) throw new SopStorageError("共享 SaaS 数据库不支持租户请求执行整库恢复。 ");
    if (this.restoring) throw new SopStorageError("SOP 数据库正在恢复中。");
    this.restoring = true;
    try {
      await replaceSopBackup({
        databasePath: this.databasePath, backupRoot: this.backupRoot, fileName,
        validate: (path) => SopDatabase.validateBackup(path),
        beforeReplace: () => { this.connection.pragma("wal_checkpoint(TRUNCATE)"); this.connection.close(); },
        afterReplace: () => { this.connection = this.open(); },
      });
    } finally { this.restoring = false; }
  }

  /** 离线修复入口，可用于原数据库已经损坏的情况；调用前必须停止 BFF。 */
  static async restoreOffline(options: SopDatabaseOptions, fileName: string): Promise<void> {
    const dataRoot = options.sopDataRoot ?? join(process.cwd(), ".data", "sops");
    await mkdir(dataRoot, { recursive: true });
    await replaceSopBackup({
      databasePath: options.sopDatabasePath ?? join(dataRoot, "workflows.sqlite"),
      backupRoot: join(dataRoot, "backups"), fileName,
      validate: (path) => SopDatabase.validateBackup(path),
    });
  }

  private static validateBackup(path: string): void {
    const candidate = new SopDatabase({ sopDatabasePath: path });
    try {
      // integrity_check 只验证 SQLite 结构；迁移号正确但业务表缺失也必须拒绝。
      const requiredSchema = [
        "select id, revision, schema_version, name, summary, content_json, created_at, updated_at from sop_drafts limit 0",
        "select id, workflow_id, version, schema_version, content_hash, created_by, release_notes, content_json, created_at from sop_versions limit 0",
        "select id, version, name, summary, source_workflow_id, source_version_id, parameter_schema_json, content_json, created_at, updated_at from sop_templates limit 0",
        "select issuer, tenant_id, id, workflow_id, version_id, content_hash, mode, status, input_json, output_json, error_json, node_instances_json, child_runs_json, waiting_json, definition_json, created_at, started_at, finished_at from workflow_runs limit 0",
        "select issuer, tenant_id, run_id, node_id, status, attempt, input_json, output_json, error_json, started_at, finished_at, duration_ms from workflow_node_runs limit 0",
        "select issuer, tenant_id, run_id, event_id, type, event_json, created_at from workflow_events limit 0",
        "select id, agent_profile_id, version, content_hash, name, description, snapshot_json, created_by, release_notes, created_at from agent_versions limit 0",
        "select issuer, tenant_id, id, revision, profile_json, created_at, updated_at from agent_profiles limit 0",
        "select initiated_by from workflow_runs limit 0",
        "select issuer, tenant_id, id, revision, reference, deleted_at from organization_model_connections limit 0",
        "select issuer, tenant_id, connection_id, reference, revision, config_json, created_at from organization_model_revisions limit 0",
        "select issuer, tenant_id, id, reference, charged_tokens, completion_json from organization_model_invocations limit 0",
        "select issuer,tenant_id,id,created_by,visibility,revision,agent_profile_id,agent_version_id,deleted_at,expires_at,memory_cleaned_at from organization_sessions limit 0",
        "select issuer,tenant_id,reference,skill_id,version,package_sha256,package_json,bytes,published_at,state,revision from organization_skill_versions limit 0",
        "select id,actor,action,reference,package_sha256,before_state,after_state,revision,created_at from platform_skill_audit limit 0",
        "select issuer, tenant_id, operation_id, subject, action, resource_type, resource_id, phase, detail_json, created_at from organization_audit_events limit 0",
      ];
      for (const sql of requiredSchema) candidate.database.prepare(sql).all();
      if (candidate.database.prepare("PRAGMA foreign_key_check").all().length > 0) throw new SopStorageError("备份包含不完整的外键引用。");
      candidate.database.pragma("wal_checkpoint(TRUNCATE)");
    }
    finally { candidate.onModuleDestroy(); }
  }

  onModuleDestroy(): void {
    if (this.connection.open) this.connection.close();
  }

  private open(): Database.Database {
    let database: Database.Database | undefined;
    try {
      if (this.databasePath !== ":memory:") mkdirSync(dirname(this.databasePath), { recursive: true });
      database = new Database(this.databasePath);
      database.pragma("foreign_keys = ON");
      database.pragma("busy_timeout = 5000");
      database.pragma("synchronous = NORMAL");
      database.pragma("journal_mode = WAL");
      this.assertIntegrity(database);
      this.migrate(database);
      return database;
    } catch (error) {
      if (database?.open) database.close();
      if (error instanceof SopStorageError) throw error;
      throw new SopStorageError("无法打开 SOP SQLite 数据库；请检查文件权限或从备份恢复。", {
        databasePath: this.databasePath,
        cause: String(error),
      });
    }
  }

  private assertIntegrity(database: Database.Database): void {
    const result = database.pragma("integrity_check") as Array<Record<string, unknown>>;
    const message = String(result[0]?.integrity_check ?? "unknown");
    if (message !== "ok") {
      database.close();
      throw new SopStorageError(`SOP SQLite 完整性检查失败：${message}。请从最近备份恢复。`, {
        databasePath: this.databasePath,
      });
    }
  }

  private migrate(database: Database.Database): void {
    database.exec(`
      create table if not exists schema_migrations (
        version integer primary key,
        applied_at integer not null
      );
    `);
    const current = database.prepare("select coalesce(max(version), 0) as version from schema_migrations").get() as { version: number };
    if (current.version < 1) {
      database.transaction(() => {
        database.exec(`
          create table sop_drafts (
            id text primary key,
            revision integer not null,
            schema_version integer not null,
            name text not null,
            summary text not null,
            content_json text not null,
            created_at integer not null,
            updated_at integer not null
          );
          create index sop_drafts_updated_at on sop_drafts(updated_at desc);

          create table sop_versions (
            id text primary key,
            workflow_id text not null,
            version integer not null,
            schema_version integer not null,
            content_hash text not null,
            created_by text not null,
            release_notes text not null,
            content_json text not null,
            created_at integer not null,
            unique(workflow_id, version)
          );
          create index sop_versions_workflow on sop_versions(workflow_id, version desc);

          create table sop_templates (
            id text not null,
            version integer not null,
            name text not null,
            summary text not null,
            source_workflow_id text not null,
            source_version_id text not null,
            parameter_schema_json text not null,
            content_json text not null,
            created_at integer not null,
            updated_at integer not null,
            primary key(id, version)
          );
          create index sop_templates_updated_at on sop_templates(updated_at desc);
        `);
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(1, Date.now());
      })();
    }
    if (current.version < 2) {
      database.transaction(() => {
        database.exec(`
          create table workflow_runs (
            id text primary key,
            workflow_id text not null,
            version_id text,
            content_hash text,
            mode text not null,
            status text not null,
            input_json text not null,
            output_json text,
            error_json text,
            created_at integer not null,
            started_at integer,
            finished_at integer
          );
          create index workflow_runs_workflow_created on workflow_runs(workflow_id, created_at desc);
          create index workflow_runs_status_created on workflow_runs(status, created_at desc);

          create table workflow_node_runs (
            run_id text not null,
            node_id text not null,
            status text not null,
            attempt integer not null,
            input_json text,
            output_json text,
            error_json text,
            started_at integer,
            finished_at integer,
            duration_ms integer,
            primary key(run_id, node_id),
            foreign key(run_id) references workflow_runs(id) on delete cascade
          );
          create index workflow_node_runs_status on workflow_node_runs(run_id, status);

          create table workflow_events (
            run_id text not null,
            event_id integer not null,
            type text not null,
            event_json text not null,
            created_at integer not null,
            primary key(run_id, event_id),
            foreign key(run_id) references workflow_runs(id) on delete cascade
          );
          create index workflow_events_created on workflow_events(run_id, created_at);
        `);
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(2, Date.now());
      })();
    }
    if (current.version < 3) {
      database.transaction(() => {
        database.exec(`
          create table agent_versions (
            id text primary key,
            agent_profile_id text not null,
            version integer not null,
            content_hash text not null,
            name text not null,
            description text not null,
            snapshot_json text not null,
            created_by text not null,
            release_notes text not null,
            created_at integer not null,
            unique(agent_profile_id, version)
          );
          create index agent_versions_profile on agent_versions(agent_profile_id, version desc);
          create index agent_versions_created on agent_versions(created_at desc);

          create trigger agent_versions_immutable_update
          before update on agent_versions
          begin
            select raise(abort, 'agent_versions is immutable');
          end;

          create trigger agent_versions_immutable_delete
          before delete on agent_versions
          begin
            select raise(abort, 'agent_versions is immutable');
          end;
        `);
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(3, Date.now());
      })();
    }
    if (current.version < 4) {
      database.transaction(() => {
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(4, Date.now());
      })();
    }
    if (current.version < 5) {
      database.transaction(() => {
        database.exec(`
          alter table workflow_runs add column node_instances_json text;
          alter table workflow_runs add column child_runs_json text;
          alter table workflow_runs add column waiting_json text;
        `);
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(5, Date.now());
      })();
    }
    if (current.version < 6) {
      database.transaction(() => {
        database.exec("drop table if exists approval_requests;");
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(6, Date.now());
      })();
    }
    if (current.version < 7) {
      database.transaction(() => {
        // 旧主键与唯一键不含租户；重建表以允许各租户使用相同业务 ID 和版本号。
        database.exec(`
          create table sop_drafts_next (
            issuer text not null default '', tenant_id text not null default '', id text not null,
            revision integer not null, schema_version integer not null, name text not null,
            summary text not null, content_json text not null, created_at integer not null, updated_at integer not null,
            primary key(issuer, tenant_id, id),
            check ((issuer = '') = (tenant_id = ''))
          );
          insert into sop_drafts_next(id, revision, schema_version, name, summary, content_json, created_at, updated_at)
            select id, revision, schema_version, name, summary, content_json, created_at, updated_at from sop_drafts;
          drop table sop_drafts;
          alter table sop_drafts_next rename to sop_drafts;
          create index sop_drafts_updated_at on sop_drafts(issuer, tenant_id, updated_at desc);

          create table sop_versions_next (
            issuer text not null default '', tenant_id text not null default '', id text not null,
            workflow_id text not null, version integer not null, schema_version integer not null,
            content_hash text not null, created_by text not null, release_notes text not null,
            content_json text not null, created_at integer not null,
            primary key(issuer, tenant_id, id), unique(issuer, tenant_id, workflow_id, version),
            check ((issuer = '') = (tenant_id = ''))
          );
          insert into sop_versions_next(id, workflow_id, version, schema_version, content_hash, created_by, release_notes, content_json, created_at)
            select id, workflow_id, version, schema_version, content_hash, created_by, release_notes, content_json, created_at from sop_versions;
          drop table sop_versions;
          alter table sop_versions_next rename to sop_versions;
          create index sop_versions_workflow on sop_versions(issuer, tenant_id, workflow_id, version desc);
          create trigger sop_versions_tenant_draft before insert on sop_versions
            when new.issuer != '' and not exists (
              select 1 from sop_drafts where issuer = new.issuer and tenant_id = new.tenant_id and id = new.workflow_id
            ) begin select raise(abort, 'tenant workflow draft is required'); end;

          create table sop_templates_next (
            issuer text not null default '', tenant_id text not null default '', id text not null,
            version integer not null, name text not null, summary text not null,
            source_workflow_id text not null, source_version_id text not null,
            parameter_schema_json text not null, content_json text not null,
            created_at integer not null, updated_at integer not null,
            primary key(issuer, tenant_id, id, version),
            check ((issuer = '') = (tenant_id = ''))
          );
          insert into sop_templates_next(id, version, name, summary, source_workflow_id, source_version_id, parameter_schema_json, content_json, created_at, updated_at)
            select id, version, name, summary, source_workflow_id, source_version_id, parameter_schema_json, content_json, created_at, updated_at from sop_templates;
          drop table sop_templates;
          alter table sop_templates_next rename to sop_templates;
          create index sop_templates_updated_at on sop_templates(issuer, tenant_id, updated_at desc);
          create trigger sop_templates_tenant_version before insert on sop_templates
            when new.issuer != '' and not exists (
              select 1 from sop_versions where issuer = new.issuer and tenant_id = new.tenant_id
                and id = new.source_version_id and workflow_id = new.source_workflow_id
            ) begin select raise(abort, 'tenant workflow version is required'); end;

          create table agent_versions_next (
            issuer text not null default '', tenant_id text not null default '', id text not null,
            agent_profile_id text not null, version integer not null, content_hash text not null,
            name text not null, description text not null, snapshot_json text not null,
            created_by text not null, release_notes text not null, created_at integer not null,
            primary key(issuer, tenant_id, id), unique(issuer, tenant_id, agent_profile_id, version),
            check ((issuer = '') = (tenant_id = ''))
          );
          insert into agent_versions_next(id, agent_profile_id, version, content_hash, name, description, snapshot_json, created_by, release_notes, created_at)
            select id, agent_profile_id, version, content_hash, name, description, snapshot_json, created_by, release_notes, created_at from agent_versions;
          drop table agent_versions;
          alter table agent_versions_next rename to agent_versions;
          create index agent_versions_profile on agent_versions(issuer, tenant_id, agent_profile_id, version desc);
          create index agent_versions_created on agent_versions(issuer, tenant_id, created_at desc);
          create trigger agent_versions_immutable_update before update on agent_versions
            begin select raise(abort, 'agent_versions is immutable'); end;
          create trigger agent_versions_immutable_delete before delete on agent_versions
            begin select raise(abort, 'agent_versions is immutable'); end;
        `);
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(7, Date.now());
      })();
    }
    const runColumns = this.workflowRunColumns(database);
    // master 的旧 v8 只有展示快照，phase2 的 v8 才建立租户键。
    if (!runColumns.has("issuer") && !runColumns.has("definition_json")) database.exec("alter table workflow_runs add column definition_json text");
    if (!runColumns.has("issuer")) {
      database.transaction(() => {
        database.exec(`
          create table workflow_runs_next (
            issuer text not null default '', tenant_id text not null default '', id text not null,
            workflow_id text not null, version_id text, content_hash text, mode text not null,
            status text not null, input_json text not null, output_json text, error_json text,
            node_instances_json text, child_runs_json text, waiting_json text, definition_json text,
            created_at integer not null, started_at integer, finished_at integer,
            primary key(issuer, tenant_id, id), check ((issuer = '') = (tenant_id = ''))
          );
          insert into workflow_runs_next(id, workflow_id, version_id, content_hash, mode, status,
            input_json, output_json, error_json, node_instances_json, child_runs_json, waiting_json, definition_json,
            created_at, started_at, finished_at)
            select id, workflow_id, version_id, content_hash, mode, status,
              input_json, output_json, error_json, node_instances_json, child_runs_json, waiting_json, definition_json,
              created_at, started_at, finished_at from workflow_runs;

          create table workflow_node_runs_next (
            issuer text not null default '', tenant_id text not null default '', run_id text not null,
            node_id text not null, status text not null, attempt integer not null, input_json text,
            output_json text, error_json text, started_at integer, finished_at integer, duration_ms integer,
            primary key(issuer, tenant_id, run_id, node_id),
            foreign key(issuer, tenant_id, run_id) references workflow_runs_next(issuer, tenant_id, id) on delete cascade
          );
          insert into workflow_node_runs_next(run_id, node_id, status, attempt, input_json, output_json,
            error_json, started_at, finished_at, duration_ms)
            select run_id, node_id, status, attempt, input_json, output_json,
              error_json, started_at, finished_at, duration_ms from workflow_node_runs;

          create table workflow_events_next (
            issuer text not null default '', tenant_id text not null default '', run_id text not null,
            event_id integer not null, type text not null, event_json text not null, created_at integer not null,
            primary key(issuer, tenant_id, run_id, event_id),
            foreign key(issuer, tenant_id, run_id) references workflow_runs_next(issuer, tenant_id, id) on delete cascade
          );
          insert into workflow_events_next(run_id, event_id, type, event_json, created_at)
            select run_id, event_id, type, event_json, created_at from workflow_events;

          drop table workflow_node_runs;
          drop table workflow_events;
          drop table workflow_runs;
          alter table workflow_runs_next rename to workflow_runs;
          alter table workflow_node_runs_next rename to workflow_node_runs;
          alter table workflow_events_next rename to workflow_events;
          create index workflow_runs_workflow_created on workflow_runs(issuer, tenant_id, workflow_id, created_at desc);
          create index workflow_runs_status_created on workflow_runs(issuer, tenant_id, status, created_at desc);
          create index workflow_node_runs_status on workflow_node_runs(issuer, tenant_id, run_id, status);
          create index workflow_events_created on workflow_events(issuer, tenant_id, run_id, created_at);

          create table agent_profiles (
            issuer text not null, tenant_id text not null, id text not null,
            revision integer not null, profile_json text not null,
            created_at integer not null, updated_at integer not null,
            primary key(issuer, tenant_id, id),
            check (issuer <> '' and tenant_id <> ''), check (revision >= 0)
          );
          create index agent_profiles_updated_at on agent_profiles(issuer, tenant_id, updated_at desc);
          create trigger agent_versions_tenant_profile before insert on agent_versions
            when new.issuer != '' and not exists (
              select 1 from agent_profiles where issuer = new.issuer and tenant_id = new.tenant_id
                and id = new.agent_profile_id
            ) begin select raise(abort, 'tenant agent profile is required'); end;
        `);
        database.prepare("insert or ignore into schema_migrations(version, applied_at) values (?, ?)").run(8, Date.now());
      })();
    }
    if (current.version < 9) migrateOrganizationAuthorization(database);
    if (current.version < 10) migrateOrganizationModelConnections(database);
    if (current.version < 11) migrateModelInvocations(database);
    if (current.version < 12) migrateOrganizationSessions(database);
    if (current.version < 13) migrateSessionRetention(database);
    if (current.version < 14) migrateOrganizationSkills(database);
    if (current.version < 15) {
      database.transaction(() => {
        if (!this.workflowRunColumns(database).has("definition_json")) database.exec("alter table workflow_runs add column definition_json text");
        database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(15, Date.now());
      })();
    }
    const skillMigrationVersion = reconcilePreviewSkillMigrations(database);
    if (skillMigrationVersion < 16) migrateSkillLifecycle(database);
    if (skillMigrationVersion < 17) migratePlatformSkillAudit(database);
    const after = database.prepare("select coalesce(max(version), 0) as version from schema_migrations").get() as { version: number };
    if (after.version !== latestMigrationVersion) throw new SopStorageError(`不支持的 SOP 数据库迁移版本：${after.version}。`);
  }
  private workflowRunColumns(database: Database.Database) {
    return new Set((database.pragma("table_info(workflow_runs)") as { name: string }[]).map(({ name }) => name));
  }

}
