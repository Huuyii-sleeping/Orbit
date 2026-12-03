import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { requireServiceTenant } from "@orbit/service-auth";
import { ORGANIZATION_MODEL_LIMITS as limits, type OrganizationModelCompletion, type OrganizationModelInvocation, type OrganizationModelUsage } from "@orbit/runtime-contracts";
import { SopDatabase } from "../storage/sop-database.js";
import { OrganizationModelConnectionsRepository } from "./organization-model-connections.repository.js";
import { OrganizationModelConnectionError } from "./organization-model-connection-input.js";

function invalid(): never { throw new OrganizationModelConnectionError(400, "MODEL_INVOCATION_INVALID", "模型调用参数或用量报告无效。"); }
function object(value: unknown): Record<string, unknown> { if (!value || typeof value !== "object" || Array.isArray(value)) invalid(); return value as Record<string, unknown>; }
function id(value: unknown) { if (typeof value !== "string" || !value || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) invalid(); return value; }
function completion(value: unknown): OrganizationModelCompletion {
  const data = object(value);
  if (Object.keys(data).some((key) => !["outcome", "inputTokens", "outputTokens", "errorCode"].includes(key))) invalid();
  if (!["succeeded", "failed", "cancelled"].includes(String(data.outcome))) invalid();
  const hasUsage = data.inputTokens !== undefined || data.outputTokens !== undefined;
  if (hasUsage && (![data.inputTokens, data.outputTokens].every((v) => Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= 1_000_000_000))) invalid();
  if (data.errorCode !== undefined && (typeof data.errorCode !== "string" || !/^MODEL_[A-Z_]{1,60}$/.test(data.errorCode))) invalid();
  return { outcome: data.outcome as OrganizationModelCompletion["outcome"], ...(hasUsage ? { inputTokens: Number(data.inputTokens), outputTokens: Number(data.outputTokens) } : {}),
    ...(data.errorCode ? { errorCode: String(data.errorCode) } : {}) };
}

/** 内部调用只在服务鉴权后使用；公共读取另由 controller 检查 model.read。 */
@Injectable()
export class ModelInvocationsService {
  constructor(@Inject(SopDatabase) private readonly storage: SopDatabase,
    @Inject(OrganizationModelConnectionsRepository) private readonly models: OrganizationModelConnectionsRepository,
    private readonly now: () => number = Date.now) {}

  begin(value: unknown): OrganizationModelInvocation {
    const input = object(value);
    if (Object.keys(input).some((key) => !["reference", "runId", "nodeId"].includes(key))) invalid();
    const reference = id(input.reference); const runId = id(input.runId); const nodeId = id(input.nodeId);
    const tenant = requireServiceTenant(); const now = this.now(); const day = new Date(now).toISOString().slice(0, 10);
    return this.storage.database.transaction(() => {
      const connection = this.models.forUse(reference);
      // 清理仅限技术用量账本；不删除模型配置、业务审计或运行数据。
      this.storage.database.prepare("delete from organization_model_invocations where created_at < ?").run(now - 90 * 86_400_000);
      const active = this.storage.database.prepare(`select
        count(*) as global_count, coalesce(sum(issuer=? and tenant_id=?),0) as tenant_count
        from organization_model_invocations where completion_json is null and expires_at>?`).get(tenant.issuer, tenant.tenantId, now) as { global_count: number; tenant_count: number };
      const fail = (code: string): never => { throw new OrganizationModelConnectionError(429, code, "组织模型调用额度已达上限，请稍后重试。"); };
      if (active.global_count >= limits.globalConcurrency || active.tenant_count >= limits.tenantConcurrency) fail("MODEL_CONCURRENCY_LIMIT");
      const count = this.storage.database.prepare(`select coalesce(sum(day=?),0) as calls,
        coalesce(sum(case when day=? then charged_tokens else 0 end),0) as tokens,
        coalesce(sum(created_at>?),0) as recent from organization_model_invocations where issuer=? and tenant_id=? and (day=? or created_at>?)`)
        .get(day, day, now - 60_000, tenant.issuer, tenant.tenantId, day, now - 60_000) as { calls: number; tokens: number; recent: number };
      if (count.recent >= limits.callsPerMinute) fail("MODEL_RATE_LIMIT");
      if (count.calls >= limits.callsPerDay || count.tokens + limits.reservedTokens > limits.dailyTokens) fail("MODEL_DAILY_LIMIT");
      const invocation = { id: randomUUID(), expiresAt: now + limits.leaseMs, connection };
      this.storage.database.prepare(`insert into organization_model_invocations
        (issuer,tenant_id,id,subject,reference,run_id,node_id,day,created_at,expires_at,charged_tokens) values (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(tenant.issuer, tenant.tenantId, invocation.id, tenant.subject, reference, runId, nodeId, day, now, invocation.expiresAt, limits.reservedTokens);
      return invocation;
    }).immediate();
  }

  complete(invocationId: string, value: unknown): void {
    const report = completion(value); const tenant = requireServiceTenant(); const serialized = JSON.stringify(report);
    this.storage.database.transaction(() => {
      const row = this.storage.database.prepare("select completion_json from organization_model_invocations where issuer=? and tenant_id=? and id=?")
        .get(tenant.issuer, tenant.tenantId, id(invocationId)) as { completion_json: string | null } | undefined;
      if (!row) throw new OrganizationModelConnectionError(404, "MODEL_INVOCATION_NOT_FOUND", "模型调用记录不存在。");
      if (row.completion_json !== null) {
        if (row.completion_json !== serialized) throw new OrganizationModelConnectionError(409, "MODEL_INVOCATION_CONFLICT", "模型调用已结算。");
        return;
      }
      // 两个 0 不足以证明无消耗；未知、取消和失败保守保留预留预算。
      const known = report.outcome === "succeeded" && report.inputTokens !== undefined && report.outputTokens !== undefined && report.inputTokens + report.outputTokens > 0;
      this.storage.database.prepare(`update organization_model_invocations set completion_json=?, input_tokens=?, output_tokens=?, charged_tokens=?
        where issuer=? and tenant_id=? and id=?`).run(serialized, known ? report.inputTokens! : null, known ? report.outputTokens! : null,
        known ? report.inputTokens! + report.outputTokens! : limits.reservedTokens, tenant.issuer, tenant.tenantId, invocationId);
    }).immediate();
  }

  usage(): OrganizationModelUsage {
    const tenant = requireServiceTenant(); const now = this.now(); const day = new Date(now).toISOString().slice(0, 10);
    const row = this.storage.database.prepare(`select count(*) as calls,
      coalesce(sum(completion_json is null and expires_at>?),0) as active, count(input_tokens) as known,
      coalesce(sum(input_tokens is null and (completion_json is not null or expires_at<=?)),0) as unknown,
      coalesce(sum(input_tokens),0) as inputTokens, coalesce(sum(output_tokens),0) as outputTokens,
      coalesce(sum(charged_tokens),0) as chargedTokens from organization_model_invocations where issuer=? and tenant_id=? and day=?`)
      .get(now, now, tenant.issuer, tenant.tenantId, day) as Omit<OrganizationModelUsage, "day">;
    return { day, ...row };
  }
}
