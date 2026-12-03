import type Database from "better-sqlite3";

/** 将 M4 预览库已执行的技能迁移顺延到 v16/v17，并补齐主线 v15 的运行定义列。 */
export function reconcilePreviewSkillMigrations(database: Database.Database) {
  return database.transaction(() => {
    const { version } = database.prepare("select max(version) as version from schema_migrations").get() as { version: number };
    if (version !== 15 && version !== 16) return version;
    const hasRunDefinition = database.prepare("select 1 from pragma_table_info('workflow_runs') where name = 'definition_json'").get();
    if (hasRunDefinition) return version;

    const hasSkillLifecycle = database.prepare("select 1 from pragma_table_info('organization_skill_versions') where name = 'revision'").get();
    const hasPlatformAudit = database.prepare("select 1 from sqlite_master where type = 'table' and name = 'platform_skill_audit'").get();
    if (!hasSkillLifecycle || Boolean(hasPlatformAudit) !== (version === 16)) {
      throw new Error(`SOP SQLite v${version} 缺少工作流运行定义列，且不匹配 M4 预览架构。`);
    }

    database.exec(`
      alter table workflow_runs add column definition_json text;
      update schema_migrations set version = 17 where version = 16;
      update schema_migrations set version = 16 where version = 15;
    `);
    database.prepare("insert into schema_migrations(version, applied_at) values (?, ?)").run(15, Date.now());
    return version + 1;
  }).immediate();
}
