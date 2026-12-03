import { afterEach, describe, expect, it } from "vitest";
import { runWithServiceTenant } from "@orbit/service-auth";
import { SopDatabase } from "../../../src/storage/sop-database.js";
import { OrganizationModelConnectionsRepository } from "../../../src/models/organization-model-connections.repository.js";
import { ModelInvocationsService } from "../../../src/models/model-invocations.service.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const databases: SopDatabase[] = [];
afterEach(() => databases.splice(0).forEach((database) => database.onModuleDestroy()));
const tenant = { issuer: "https://id.example", tenantId: "alpha", subject: "alice" };
function fixture() {
  const database = new SopDatabase({ sopDatabasePath: ":memory:", requireTenantContext: true }); databases.push(database);
  const models = new OrganizationModelConnectionsRepository(database);
  let now = Date.now();
  const service = new ModelInvocationsService(database, models, () => now);
  const connection = runWithServiceTenant(tenant, () => models.create({ name: "模型", provider: "openai", modelId: "test", credential: { name: "primary", version: 1 } }));
  const begin = () => service.begin({ reference: connection.reference, runId: "run", nodeId: "llm" });
  return { database, models, connection, service, begin, advance: (ms: number) => { now += ms; } };
}
describe("模型调用的原子准入与用量账本", () => {
  it("并发预留最多两个组织槽位，未知用量保守记账，完成幂等且不能跨组织结算", () => {
    const { service, begin } = fixture();
    runWithServiceTenant(tenant, () => {
      const first = begin(); const second = begin();
      expect(() => begin()).toThrowError(expect.objectContaining({ code: "MODEL_CONCURRENCY_LIMIT" }));
      service.complete(first.id, { outcome: "succeeded", inputTokens: 8, outputTokens: 4 });
      service.complete(first.id, { outcome: "succeeded", inputTokens: 8, outputTokens: 4 });
      expect(() => service.complete(first.id, { outcome: "succeeded", inputTokens: 1, outputTokens: 1 })).toThrowError(expect.objectContaining({ statusCode: 409 }));
      service.complete(second.id, { outcome: "failed", errorCode: "MODEL_UPSTREAM_ERROR" });
      expect(service.usage()).toMatchObject({ calls: 2, active: 0, known: 1, unknown: 1, inputTokens: 8, outputTokens: 4 });
      expect(service.usage().chargedTokens).toBeGreaterThan(12);
      runWithServiceTenant({ ...tenant, tenantId: "beta" }, () => {
        expect(() => service.complete(first.id, { outcome: "succeeded", inputTokens: 8, outputTokens: 4 })).toThrowError(expect.objectContaining({ statusCode: 404 }));
        expect(service.usage().calls).toBe(0);
      });
    });
  });
  it("租约过期释放并发但保留预算，停用与跨 issuer 在预留前拒绝；重开服务保留账本", async () => {
    const { database, service, models, connection, begin, advance } = fixture();
    runWithServiceTenant(tenant, () => {
      begin(); begin(); advance(75_000);
      expect(service.usage()).toMatchObject({ active: 0, unknown: 2 });
      const reopened = new ModelInvocationsService(database, models);
      expect(reopened.usage().calls).toBe(2);
      begin();
      models.setDeleted(connection.id, 1, true);
      expect(() => begin()).toThrowError(expect.objectContaining({ code: "MODEL_CONNECTION_DELETED" }));
    });
    runWithServiceTenant({ ...tenant, issuer: "https://other.example" }, () => {
      expect(() => begin()).toThrowError(expect.objectContaining({ statusCode: 404 }));
    });
    const root = await mkdtemp(join(tmpdir(), "orbit-model-ledger-restart-"));
    let disk = new SopDatabase({ sopDataRoot: root, requireTenantContext: true });
    try {
      runWithServiceTenant(tenant, () => {
        const connections = new OrganizationModelConnectionsRepository(disk);
        const connection = connections.create({ name: "持久化", provider: "openai", modelId: "test", credential: { name: "primary", version: 1 } });
        const ledger = new ModelInvocationsService(disk, connections);
        const call = ledger.begin({ reference: connection.reference, runId: "run", nodeId: "llm" });
        ledger.complete(call.id, { outcome: "succeeded", inputTokens: 8, outputTokens: 4 });
        ledger.begin({ reference: connection.reference, runId: "run", nodeId: "llm" });
        disk.onModuleDestroy(); disk = new SopDatabase({ sopDataRoot: root, requireTenantContext: true });
        expect(new ModelInvocationsService(disk, new OrganizationModelConnectionsRepository(disk)).usage())
          .toMatchObject({ calls: 2, known: 1, active: 1, chargedTokens: 9_228, inputTokens: 8, outputTokens: 4 });
      });
    } finally { disk.onModuleDestroy(); await rm(root, { recursive: true, force: true }); }
  });
  it("分钟和每日额度持久有效，UTC 日期切换后恢复；无效报告不能退还预算", () => {
    const { begin, service, advance } = fixture();
    runWithServiceTenant(tenant, () => {
      for (let i = 0; i < 20; i++) { const call = begin(); service.complete(call.id, { outcome: "failed" }); }
      expect(() => begin()).toThrowError(expect.objectContaining({ code: "MODEL_RATE_LIMIT" }));
      advance(61_000);
      const call = begin();
      expect(() => service.complete(call.id, { outcome: "succeeded", inputTokens: -1, outputTokens: 0 })).toThrowError(expect.objectContaining({ statusCode: 400 }));
      service.complete(call.id, { outcome: "failed" });
      for (let i = 21; i < 100; i++) { advance(61_000); const next = begin(); service.complete(next.id, { outcome: "failed" }); }
      advance(61_000);
      expect(() => begin()).toThrowError(expect.objectContaining({ code: "MODEL_DAILY_LIMIT" }));
      advance(86_400_000);
      expect(() => begin()).not.toThrow();
    });
  });
  it("全局十个模型槽位跨组织共享，供应商超额用量如实记账并阻止后续调用", () => {
    const { begin, service, models, connection } = fixture();
    const issued: Array<{ identity: typeof tenant; id: string }> = [];
    for (let index = 0; index < 10; index++) {
      const identity = { ...tenant, tenantId: `load-${index}` };
      runWithServiceTenant(identity, () => {
        const own = models.create({ ...connection, name: "模型" });
        issued.push({ identity, id: service.begin({ reference: own.reference, runId: "run", nodeId: "llm" }).id });
      });
    }
    runWithServiceTenant(tenant, () => expect(() => begin()).toThrowError(expect.objectContaining({ code: "MODEL_CONCURRENCY_LIMIT" })));
    for (const item of issued) runWithServiceTenant(item.identity, () => service.complete(item.id, { outcome: "failed" }));
    runWithServiceTenant(tenant, () => {
      const call = begin(); service.complete(call.id, { outcome: "succeeded", inputTokens: 1_000_000, outputTokens: 1 });
      expect(service.usage().chargedTokens).toBe(1_000_001);
      expect(() => begin()).toThrowError(expect.objectContaining({ code: "MODEL_DAILY_LIMIT" }));
    });
  });
  it("UTC 跨日不能绕过一分钟频率限制", () => {
    const { begin, service, advance } = fixture();
    const midnight = new Date(); midnight.setUTCHours(24, 0, 0, 0);
    advance(midnight.getTime() - Date.now() - 5_000);
    runWithServiceTenant(tenant, () => {
      for (let i = 0; i < 20; i++) { const call = begin(); service.complete(call.id, { outcome: "failed" }); }
      advance(6_000);
      expect(() => begin()).toThrowError(expect.objectContaining({ code: "MODEL_RATE_LIMIT" }));
      advance(60_000); expect(() => begin()).not.toThrow();
    });
  });
});
