import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { OrganizationModelConnection, OrganizationModelConnectionInput, OrganizationModelConnectionRevision, OrganizationModelConnectionsPage } from "@orbit/runtime-contracts";
import { SopDatabase } from "../storage/sop-database.js";
import { OrganizationModelConnectionError, parseModelPage } from "./organization-model-connection-input.js";

type Row = { id: string; revision: number; reference: string; config_json: string; created_at: number; deleted_at: number | null };
/** 首期控制面存储保护：已删除连接与历史修订仍占额，避免通过删除绕过上限。 */
export const ORGANIZATION_MODEL_LIMITS = { connections: 100, revisions: 1000 } as const;
const select = `select c.id, c.revision, c.reference, r.config_json, r.created_at, c.deleted_at
  from organization_model_connections c join organization_model_revisions r
  on r.issuer=c.issuer and r.tenant_id=c.tenant_id and r.connection_id=c.id and r.reference=c.reference`;
function summary(row: Row): OrganizationModelConnection {
  return { ...JSON.parse(row.config_json) as OrganizationModelConnectionInput, id: row.id, revision: row.revision,
    reference: row.reference, createdAt: row.created_at, ...(row.deleted_at === null ? {} : { deletedAt: row.deleted_at }) };
}

/** 只保存组织配置与凭据引用；SQLite 事务保证 revision、历史和审计一致。 */
@Injectable()
export class OrganizationModelConnectionsRepository {
  constructor(@Inject(SopDatabase) private readonly storage: SopDatabase) {}

  /** 在远端凭据验证前预检，并在写事务内再次检查以覆盖并发窗口。 */
  assertCapacity(creating: boolean): void {
    const { issuer, tenantId } = this.storage.tenantScope();
    const count = (table: string) => (this.storage.database.prepare(`select count(*) as count from ${table} where issuer=? and tenant_id=?`)
      .get(issuer, tenantId) as { count: number }).count;
    if ((creating && count("organization_model_connections") >= ORGANIZATION_MODEL_LIMITS.connections)
      || count("organization_model_revisions") >= ORGANIZATION_MODEL_LIMITS.revisions) {
      throw new OrganizationModelConnectionError(429, "MODEL_CONNECTION_STORAGE_LIMIT", "组织模型连接或历史修订已达上限，请联系管理员。");
    }
  }

  list(input: { limit?: number; cursor?: string; deleted?: boolean } = {}): OrganizationModelConnectionsPage {
    const scope = this.storage.tenantScope();
    const { limit, cursor, deleted } = parseModelPage(input);
    const rows = this.storage.database.prepare(`${select} where c.issuer=? and c.tenant_id=? and c.id > ?
      and ${deleted ? "c.deleted_at is not null" : "c.deleted_at is null"} order by c.id limit ?`)
      .all(scope.issuer, scope.tenantId, cursor, limit + 1) as Row[];
    return { connections: rows.slice(0, limit).map(summary), ...(rows.length > limit ? { nextCursor: rows[limit - 1]!.id } : {}) };
  }

  current(id: string, expectedRevision?: number): OrganizationModelConnection {
    const { issuer, tenantId } = this.storage.tenantScope();
    const row = this.storage.database.prepare(`${select} where c.issuer=? and c.tenant_id=? and c.id=?`).get(issuer, tenantId, id) as Row | undefined;
    if (!row) throw new OrganizationModelConnectionError(404, "MODEL_CONNECTION_NOT_FOUND", "模型连接不存在。");
    if (expectedRevision !== undefined && row.revision !== expectedRevision) throw new OrganizationModelConnectionError(409, "MODEL_CONNECTION_REVISION_CONFLICT", "模型连接已变化，请重新读取后重试。");
    return summary(row);
  }

  forUse(reference: string): OrganizationModelConnectionRevision {
    const { issuer, tenantId } = this.storage.tenantScope();
    const row = this.storage.database.prepare(`select c.id, r.revision, r.reference, r.config_json, r.created_at, c.deleted_at
      from organization_model_revisions r join organization_model_connections c
      on c.issuer=r.issuer and c.tenant_id=r.tenant_id and c.id=r.connection_id
      where r.issuer=? and r.tenant_id=? and r.reference=?`).get(issuer, tenantId, reference) as Row | undefined;
    if (!row) throw new OrganizationModelConnectionError(404, "MODEL_CONNECTION_NOT_FOUND", "模型连接不存在。");
    if (row.deleted_at !== null) throw new OrganizationModelConnectionError(409, "MODEL_CONNECTION_DELETED", "模型连接已停用。");
    return summary(row);
  }

  create(input: OrganizationModelConnectionInput, id = randomUUID()): OrganizationModelConnection {
    const { issuer, tenantId } = this.storage.tenantScope();
    const reference = `org-connection:${randomUUID()}`; const createdAt = Date.now();
    return this.storage.database.transaction(() => {
      this.assertCapacity(true);
      this.storage.database.prepare(`insert into organization_model_revisions values (?, ?, ?, ?, ?, ?, ?)`).run(issuer, tenantId, id, reference, 1, JSON.stringify(input), createdAt);
      this.storage.database.prepare(`insert into organization_model_connections values (?, ?, ?, ?, ?, null)`).run(issuer, tenantId, id, 1, reference);
      return this.current(id);
    }).immediate();
  }

  update(id: string, revision: number, input: OrganizationModelConnectionInput): OrganizationModelConnection {
    return this.storage.database.transaction(() => {
      const current = this.current(id, revision);
      if (current.deletedAt !== undefined) throw new OrganizationModelConnectionError(409, "MODEL_CONNECTION_DELETED", "模型连接已停用。");
      this.assertCapacity(false);
      const { issuer, tenantId } = this.storage.tenantScope();
      const reference = `org-connection:${randomUUID()}`;
      this.storage.database.prepare(`insert into organization_model_revisions values (?, ?, ?, ?, ?, ?, ?)`).run(issuer, tenantId, id, reference, revision + 1, JSON.stringify(input), Date.now());
      this.storage.database.prepare(`update organization_model_connections set revision=?, reference=? where issuer=? and tenant_id=? and id=?`).run(revision + 1, reference, issuer, tenantId, id);
      return this.current(id);
    }).immediate();
  }

  setDeleted(id: string, revision: number, deleted: boolean): OrganizationModelConnection {
    return this.storage.database.transaction(() => {
      const current = this.current(id, revision);
      const { issuer, tenantId } = this.storage.tenantScope();
      this.storage.database.prepare(`update organization_model_connections set revision=?, deleted_at=? where issuer=? and tenant_id=? and id=?`)
        .run(revision + 1, deleted ? current.deletedAt ?? Date.now() : null, issuer, tenantId, id);
      return this.current(id);
    }).immediate();
  }
}
