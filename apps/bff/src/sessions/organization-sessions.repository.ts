import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { requireServiceTenant } from "@orbit/service-auth";
import type { CreateOrganizationSession, OrganizationSession, OrganizationSessionsPage, OrganizationSessionVisibility } from "@orbit/runtime-contracts";
import { SopDatabase } from "../storage/sop-database.js";
import { OrganizationSessionError } from "./organization-sessions.errors.js";

type Row = { id: string; created_by: string; visibility: OrganizationSessionVisibility; revision: number; title: string;
  agent_profile_id: string; agent_version_id: string; created_at: number; updated_at: number; deleted_at: number | null };
const columns = "id,created_by,visibility,revision,title,agent_profile_id,agent_version_id,created_at,updated_at,deleted_at";
function summary(row: Row): OrganizationSession {
  return { id: row.id, createdBy: row.created_by, visibility: row.visibility, revision: row.revision, title: row.title,
    agentProfileId: row.agent_profile_id, agentVersionId: row.agent_version_id, createdAt: row.created_at, updatedAt: row.updated_at };
}
function hidden(): never { throw new OrganizationSessionError(404, "SESSION_NOT_FOUND", "会话不存在。"); }

/** 每次查询执行组织与个人可见性过滤；管理员角色不能绕过私有会话边界。 */
@Injectable()
export class OrganizationSessionsRepository {
  constructor(@Inject(SopDatabase) private readonly storage: SopDatabase) {}

  list(input: { limit?: number; cursor?: string } = {}): OrganizationSessionsPage {
    const { issuer, tenantId, subject } = requireServiceTenant(); const limit = input.limit ?? 50; const cursor = input.cursor ?? "";
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || typeof cursor !== "string" || cursor.length > 36 || cursor && !/^[a-f0-9-]{36}$/.test(cursor)) {
      throw new OrganizationSessionError(400, "SESSION_PAGE_INVALID", "会话分页参数无效。");
    }
    const rows = this.storage.database.prepare(`select ${columns} from organization_sessions where issuer=? and tenant_id=?
      and deleted_at is null and expires_at>? and (created_by=? or visibility='organization') and id>? order by id limit ?`)
      .all(issuer, tenantId, Date.now(), subject, cursor, limit + 1) as Row[];
    return { sessions: rows.slice(0, limit).map(summary), ...(rows.length > limit ? { nextCursor: rows[limit - 1]!.id } : {}) };
  }

  get(id: string): OrganizationSession {
    const { issuer, tenantId, subject } = requireServiceTenant();
    const row = this.storage.database.prepare(`select ${columns} from organization_sessions where issuer=? and tenant_id=? and id=?
      and deleted_at is null and expires_at>? and (created_by=? or visibility='organization')`).get(issuer, tenantId, id, Date.now(), subject) as Row | undefined;
    return row ? summary(row) : hidden();
  }

  create(input: CreateOrganizationSession, id = randomUUID()): OrganizationSession {
    const { issuer, tenantId, subject } = requireServiceTenant(); const now = Date.now();
    return this.storage.database.transaction(() => {
      const count = this.storage.database.prepare("select count(*) as count from organization_sessions where issuer=? and tenant_id=?").get(issuer, tenantId) as { count: number };
      if (count.count >= 1000) throw new OrganizationSessionError(429, "SESSION_STORAGE_LIMIT", "组织会话数量已达上限。");
      this.storage.database.prepare(`insert into organization_sessions
        (issuer,tenant_id,id,created_by,visibility,revision,title,agent_profile_id,agent_version_id,created_at,updated_at,expires_at)
        values (?,?,?,?,'private',0,?,?,?,?,?,?)`).run(issuer, tenantId, id, subject, input.title, input.agentProfileId, input.agentVersionId, now, now, now + 30 * 86_400_000);
      return this.get(id);
    }).immediate();
  }

  /** 仅供部署清理服务使用；不作为任何用户查询接口。 */
  cleanupCandidates() {
    return this.storage.database.prepare(`select issuer,tenant_id as tenantId,id,created_by as subject from organization_sessions
      where memory_cleaned_at is null and (deleted_at is not null or expires_at<=?) limit 25`).all(Date.now()) as Array<{ issuer: string; tenantId: string; id: string; subject: string }>;
  }

  markCleaned(id: string) {
    const { issuer, tenantId } = requireServiceTenant();
    this.storage.database.prepare(`update organization_sessions set memory_cleaned_at=? where issuer=? and tenant_id=? and id=?
      and (deleted_at is not null or expires_at<=?)`).run(Date.now(), issuer, tenantId, id, Date.now());
  }

  change(id: string, expectedRevision: number, change: { visibility: OrganizationSessionVisibility } | { deleted: true }): OrganizationSession {
    return this.storage.database.transaction(() => {
      const session = this.get(id); const { issuer, tenantId, subject } = requireServiceTenant();
      if (session.createdBy !== subject) throw new OrganizationSessionError(403, "SESSION_OWNER_REQUIRED", "只有会话创建者可以修改可见性或删除。");
      if (session.revision !== expectedRevision) throw new OrganizationSessionError(409, "SESSION_REVISION_CONFLICT", "会话状态已改变，请重新读取后重试。");
      const now = Date.now();
      this.storage.database.prepare(`update organization_sessions set revision=revision+1,updated_at=?,visibility=?,deleted_at=?
        where issuer=? and tenant_id=? and id=?`).run(now, "visibility" in change ? change.visibility : session.visibility, "deleted" in change ? now : null, issuer, tenantId, id);
      return { ...session, revision: session.revision + 1, updatedAt: now, ...("visibility" in change ? { visibility: change.visibility } : {}) };
    }).immediate();
  }
}
