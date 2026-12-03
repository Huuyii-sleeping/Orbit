import { afterEach, describe, expect, it, vi } from "vitest";
import { SopDatabase } from "../../../src/storage/sop-database.js";
import { OrganizationOperationsService } from "../../../src/identity/organization-operations.service.js";
import { verifiedIdentityFromClaims } from "../../../src/identity/organization-claims.js";
import { runWithOrganizationAuthorization } from "../../../src/identity/organization-authorization.js";
import { OrganizationModelConnectionsRepository } from "../../../src/models/organization-model-connections.repository.js";
import { OrganizationModelConnectionsService } from "../../../src/models/organization-model-connections.service.js";

const databases: SopDatabase[] = [];
afterEach(() => { for (const database of databases.splice(0)) database.onModuleDestroy(); });
const identity = (roles = ["admin"], tenantId = "alpha", issuer = "https://id.example") => verifiedIdentityFromClaims({
  iss: issuer, sub: "alice", organization: { member: { id: tenantId } }, orbit_org_roles: { [tenantId]: roles },
});
const as = <T>(roles: string[], operation: () => T, tenantId = "alpha", issuer = "https://id.example") => runWithOrganizationAuthorization(identity(roles, tenantId, issuer), operation);
const input = { name: "组织模型", provider: "openai-compatible" as const, modelId: "model", baseUrl: "https://models.example/v1", credential: { name: "primary", version: 1 } };
function fixture() {
  const database = new SopDatabase({ sopDatabasePath: ":memory:", requireTenantContext: true }); databases.push(database);
  const credentials = { verify: vi.fn(async () => {}) };
  const repository = new OrganizationModelConnectionsRepository(database);
  const service = new OrganizationModelConnectionsService(repository, new OrganizationOperationsService(database), credentials);
  return { database, service, credentials };
}

describe("组织模型连接元数据与授权", () => {
  it("管理权限和使用权限分别授权，无身份、查看者与编辑者不能管理连接", async () => {
    const { service, credentials } = fixture();
    expect(() => service.list()).toThrowError(expect.objectContaining({ code: "PERMISSION_DENIED" }));
    for (const roles of [["viewer"], ["editor"], ["operator"], ["publisher"], ["approver"]]) {
      await as(roles, async () => { await expect(service.create(input)).rejects.toMatchObject({ code: "PERMISSION_DENIED" }); });
    }
    expect(credentials.verify).not.toHaveBeenCalled();
    const saved = await as(["admin"], () => service.create(input));
    as(["editor"], () => expect(service.forUse(saved.reference)).toMatchObject({ id: saved.id }));
    as(["viewer"], () => expect(() => service.forUse(saved.reference)).toThrowError(expect.objectContaining({ code: "PERMISSION_DENIED" })));
  });

  it("跨组织与跨 issuer 不可查询、使用或修改连接，不访问凭据服务", async () => {
    const { service, credentials } = fixture();
    const saved = await as(["admin"], () => service.create(input)); credentials.verify.mockClear();
    for (const [tenant, issuer] of [["beta", "https://id.example"], ["alpha", "https://other.example"]]) {
      await as(["admin"], async () => {
        expect(service.list().connections).toEqual([]);
        expect(() => service.forUse(saved.reference)).toThrowError(expect.objectContaining({ statusCode: 404 }));
        await expect(service.update(saved.id, { ...input, expectedRevision: 1 })).rejects.toMatchObject({ statusCode: 404 });
        expect(() => service.setDeleted(saved.id, { expectedRevision: 1 }, true)).toThrowError(expect.objectContaining({ statusCode: 404 }));
      }, tenant, issuer);
    }
    expect(credentials.verify).not.toHaveBeenCalled();
  });

  it("修订与凭据版本固定，删除恢复也推进 revision，旧编辑不能复活或覆盖配置", async () => {
    const { service } = fixture();
    await as(["admin"], async () => {
      const first = await service.create(input);
      const next = await service.update(first.id, { ...input, credential: { name: "primary", version: 2 }, expectedRevision: 1 });
      expect(next.revision).toBe(2); expect(next.reference).not.toBe(first.reference);
      expect(service.forUse(first.reference).credential.version).toBe(1);
      const deleted = service.setDeleted(first.id, { expectedRevision: 2 }, true);
      expect(deleted.revision).toBe(3);
      expect(service.list().connections).toEqual([]);
      expect(() => service.forUse(next.reference)).toThrowError(expect.objectContaining({ code: "MODEL_CONNECTION_DELETED" }));
      await expect(service.update(first.id, { ...input, expectedRevision: 2 })).rejects.toMatchObject({ statusCode: 409 });
      const restored = service.setDeleted(first.id, { expectedRevision: 3 }, false);
      expect(restored.revision).toBe(4);
      expect(() => service.setDeleted(first.id, { expectedRevision: 3 }, true)).toThrowError(expect.objectContaining({ statusCode: 409 }));
      expect(service.forUse(first.reference).credential.version).toBe(1);
    });
  });

  it("凭据检查期间发生并发更新时，事务再次比较 revision，不生成意外修订", async () => {
    const { service, credentials } = fixture();
    await as(["admin"], async () => {
      const saved = await service.create(input);
      let release!: () => void;
      credentials.verify.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
      const pending = service.update(saved.id, { ...input, name: "迟到", expectedRevision: 1 });
      await service.update(saved.id, { ...input, name: "已保存", expectedRevision: 1 });
      release();
      await expect(pending).rejects.toMatchObject({ statusCode: 409 });
      expect(service.list().connections[0]).toMatchObject({ name: "已保存", revision: 2 });
    });
  });

  it("成功审计与元数据原子提交，凭据失败或非法输入不能产生目录项，正文不进入审计", async () => {
    const { service, credentials, database } = fixture();
    await as(["admin"], async () => {
      await expect(service.create({ ...input, apiKey: "DO_NOT_PERSIST" })).rejects.toMatchObject({ statusCode: 400 });
      credentials.verify.mockRejectedValueOnce(new Error("credential unavailable"));
      await expect(service.create(input)).rejects.toThrow("credential unavailable");
      expect(service.list().connections).toEqual([]);
      database.database.exec("create trigger fail_model_audit before insert on organization_audit_events when new.phase = 'succeeded' begin select raise(abort, 'audit unavailable'); end");
      await expect(service.create(input)).rejects.toThrow("audit unavailable");
      expect(service.list().connections).toEqual([]);
      expect(database.database.prepare("select count(*) as count from organization_model_revisions").get()).toEqual({ count: 0 });
      expect(JSON.stringify(database.database.prepare("select * from organization_audit_events").all())).not.toContain("DO_NOT_PERSIST");
    });
  });

  it("目录分页有界，游标不能改变归属，数据库拒绝修改历史修订", async () => {
    const { service, database } = fixture();
    await as(["admin"], async () => {
      const first = await service.create(input); await service.create(input); await service.create(input);
      const page = service.list({ limit: 2 }); expect(page.connections).toHaveLength(2); expect(page.nextCursor).toBeTruthy();
      const tail = service.list({ limit: 2, cursor: page.nextCursor }); expect(tail.connections).toHaveLength(1);
      expect(new Set([...page.connections, ...tail.connections].map((item) => item.id)).size).toBe(3);
      expect(() => service.list({ limit: 101 })).toThrowError(expect.objectContaining({ statusCode: 400 }));
      expect(() => database.database.prepare("update organization_model_revisions set config_json = '{}' where reference = ?").run(first.reference)).toThrow(/immutable/);
    });
  });

  it("删除不释放组织连接存储额度，超额在访问 OpenBao 前拒绝，不挤占另一组织", async () => {
    const { service, credentials } = fixture();
    await as(["admin"], async () => {
      const saved = await service.create(input);
      for (let index = 1; index < 100; index++) await service.create(input);
      service.setDeleted(saved.id, { expectedRevision: 1 }, true);
      credentials.verify.mockClear();
      await expect(service.create(input)).rejects.toMatchObject({ code: "MODEL_CONNECTION_STORAGE_LIMIT", statusCode: 429 });
      expect(credentials.verify).not.toHaveBeenCalled();
      expect(service.list({ deleted: true }).connections).toHaveLength(1);
    });
    await as(["admin"], () => expect(service.create(input)).resolves.toMatchObject({ revision: 1 }), "beta");
  });

  it("不可变历史修订总数有上限，达到上限后仍能停用与恢复", async () => {
    const { service, credentials } = fixture();
    await as(["admin"], async () => {
      let saved = await service.create(input);
      for (let revision = 1; revision < 1000; revision++) saved = await service.update(saved.id, { ...input, expectedRevision: revision });
      credentials.verify.mockClear();
      await expect(service.update(saved.id, { ...input, expectedRevision: 1000 })).rejects.toMatchObject({ statusCode: 429 });
      expect(credentials.verify).not.toHaveBeenCalled();
      service.setDeleted(saved.id, { expectedRevision: 1000 }, true);
      expect(service.setDeleted(saved.id, { expectedRevision: 1001 }, false).revision).toBe(1002);
    });
  });
});
