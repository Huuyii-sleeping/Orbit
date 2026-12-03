import { randomUUID, createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { currentServiceTenant, requireServiceTenant } from "@orbit/service-auth";
import type { OrganizationSkillVersion } from "@orbit/runtime-contracts";
import { SopDatabase } from "../storage/sop-database.js";
import { OrganizationSkillError, validateOrganizationSkillPackage } from "./organization-skill-package.js";

type Row = { issuer: string; tenant_id: string; reference: string; skill_id: string; version: string; name: string;
  package_sha256: string; package_json: string; bytes: number; created_by: string; created_at: number; published_at: number | null };
function summary(row: Row): OrganizationSkillVersion {
  return { reference: row.reference, scope: row.issuer ? "organization" : "public", skillId: row.skill_id, name: row.name, version: row.version,
    packageSha256: row.package_sha256, bytes: row.bytes, published: row.published_at !== null, createdBy: row.created_by, createdAt: row.created_at,
    ...(row.published_at !== null ? { publishedAt: row.published_at } : {}) };
}

/** 组织私有版本与平台公共版本使用不同物理命名空间，永远不回退到本机技能目录。 */
@Injectable()
export class OrganizationSkillsRepository {
  constructor(@Inject(SopDatabase) private readonly storage: SopDatabase) {}
  list(input: { scope?: unknown; limit?: unknown; cursor?: unknown }) {
    if (Object.keys(input).some((key) => !["scope", "limit", "cursor"].includes(key))) throw new OrganizationSkillError(400, "SKILL_PAGE_INVALID");
    const scope = input.scope ?? "organization"; const limit = input.limit === undefined ? 50 : Number(input.limit); const cursor = input.cursor ?? "";
    if (typeof scope !== "string" || !["organization", "public"].includes(scope)
      || input.limit !== undefined && typeof input.limit !== "number" && typeof input.limit !== "string"
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || typeof cursor !== "string"
      || cursor.length > 60 || cursor && !/^(?:org|public)-skill:[a-f0-9-]{36}$/.test(cursor)) throw new OrganizationSkillError(400, "SKILL_PAGE_INVALID");
    const tenant = requireServiceTenant();
    const rows = this.storage.database.prepare(`select * from organization_skill_versions where issuer=? and tenant_id=? and reference>?
      ${scope === "public" ? "and published_at is not null" : ""} order by reference limit ?`)
      .all(scope === "public" ? "" : tenant.issuer, scope === "public" ? "" : tenant.tenantId, cursor, limit + 1) as Row[];
    return { items: rows.slice(0, limit).map(summary), ...(rows.length > limit ? { nextCursor: rows[limit - 1]!.reference } : {}) };
  }
  read(reference: string) {
    if (!/^(?:org|public)-skill:[a-f0-9-]{36}$/.test(reference)) throw new OrganizationSkillError(404, "SKILL_NOT_FOUND", "技能不存在。");
    const tenant = requireServiceTenant(); const publicSkill = reference.startsWith("public-");
    const row = this.storage.database.prepare(`select * from organization_skill_versions where issuer=? and tenant_id=? and reference=?
      ${publicSkill ? "and published_at is not null" : ""}`).get(publicSkill ? "" : tenant.issuer, publicSkill ? "" : tenant.tenantId, reference) as Row | undefined;
    if (!row) throw new OrganizationSkillError(404, "SKILL_NOT_FOUND", "技能不存在。");
    if (createHash("sha256").update(row.package_json).digest("hex") !== row.package_sha256) throw new OrganizationSkillError(503, "SKILL_PACKAGE_CORRUPT");
    return { summary: summary(row), package: JSON.parse(row.package_json) as ReturnType<typeof validateOrganizationSkillPackage>["package"] };
  }
  upload(input: unknown) {
    const tenant = requireServiceTenant();
    return this.insert(input, tenant.issuer, tenant.tenantId, tenant.subject, false);
  }
  publish(reference: string, hash: string) {
    const current = this.read(reference).summary;
    if (current.scope !== "organization") throw new OrganizationSkillError(403, "SKILL_PLATFORM_ONLY", "公共技能仅由平台维护。");
    if (current.packageSha256 !== hash) throw new OrganizationSkillError(409, "SKILL_HASH_CONFLICT");
    const { issuer, tenantId } = requireServiceTenant();
    this.storage.database.prepare("update organization_skill_versions set published_at=coalesce(published_at,?) where issuer=? and tenant_id=? and reference=?")
      .run(Date.now(), issuer, tenantId, reference);
    return this.read(reference).summary;
  }
  /** 平台维护 CLI 专用，无 HTTP 调用路径；租户管理员及受信租户回调均不得调用。 */
  importPublic(input: unknown) {
    if (this.storage.isTenantScoped || currentServiceTenant()) throw new OrganizationSkillError(403, "SKILL_PLATFORM_ONLY");
    return this.insert(input, "", "", "platform", true);
  }
  private insert(input: unknown, issuer: string, tenantId: string, subject: string, publish: boolean) {
    const validated = validateOrganizationSkillPackage(input); const { id, name, version } = validated.manifest;
    return this.storage.database.transaction(() => {
      const existing = this.storage.database.prepare("select * from organization_skill_versions where issuer=? and tenant_id=? and skill_id=? and version=?").get(issuer, tenantId, id, version) as Row | undefined;
      if (existing) {
        if (existing.package_sha256 !== validated.hash) throw new OrganizationSkillError(409, "SKILL_VERSION_CONFLICT", "技能版本已存在且内容不同。");
        return summary(existing);
      }
      const count = this.storage.database.prepare("select count(*) as count,coalesce(sum(bytes),0) as bytes from organization_skill_versions where issuer=? and tenant_id=?").get(issuer, tenantId) as { count: number; bytes: number };
      if (count.count >= 1000 || count.bytes + validated.bytes > 8_388_608) throw new OrganizationSkillError(429, "SKILL_STORAGE_LIMIT");
      const reference = `${issuer ? "org" : "public"}-skill:${randomUUID()}`; const now = Date.now();
      this.storage.database.prepare(`insert into organization_skill_versions
        (issuer,tenant_id,reference,skill_id,version,name,package_sha256,package_json,bytes,created_by,created_at,published_at)
        values (?,?,?,?,?,?,?,?,?,?,?,?)`).run(issuer, tenantId, reference, id, version, name, validated.hash, validated.canonical, validated.bytes, subject, now, publish ? now : null);
      return summary(this.storage.database.prepare("select * from organization_skill_versions where issuer=? and tenant_id=? and reference=?").get(issuer, tenantId, reference) as Row);
    }).immediate();
  }
}
