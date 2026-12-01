import { afterEach, describe, expect, it } from "vitest";
import { SopDatabase } from "../../../src/storage/sop-database.js";
import { OrganizationOperationsService } from "../../../src/identity/organization-operations.service.js";
import { OrganizationSessionsRepository } from "../../../src/sessions/organization-sessions.repository.js";
import { OrganizationSessionsService } from "../../../src/sessions/organization-sessions.service.js";
import { OrganizationModelConnectionsRepository } from "../../../src/models/organization-model-connections.repository.js";
import { SqliteAgentVersionRepository } from "../../../src/agents/sqlite-agent-version.repository.js";
import { runWithOrganizationAuthorization } from "../../../src/identity/organization-authorization.js";
import { verifiedIdentityFromClaims } from "../../../src/identity/organization-claims.js";

const databases: SopDatabase[] = [];
afterEach(() => databases.splice(0).forEach((database) => database.onModuleDestroy()));
const as = <T>(subject: string, action: () => T, roles = ["admin"], tenantId = "alpha", issuer = "https://id.example") => runWithOrganizationAuthorization(verifiedIdentityFromClaims({
  iss: issuer, sub: subject, organization: { org: { id: tenantId } }, orbit_org_roles: { [tenantId]: roles },
}), action);
function fixture() {
  const database = new SopDatabase({ sopDatabasePath: ":memory:", requireTenantContext: true }); databases.push(database);
  const models = new OrganizationModelConnectionsRepository(database); const versions = new SqliteAgentVersionRepository(database);
  const repository = new OrganizationSessionsRepository(database);
  const service = new OrganizationSessionsService(repository, new OrganizationOperationsService(database), versions, models);
  const version = as("alice", () => {
    database.database.prepare("insert into agent_profiles values (?,?,?,?,?,?,?)").run("https://id.example", "alpha", "assistant", 0, "{}", 1, 1);
    const model = models.create({ name: "模型", provider: "openai", modelId: "test", credential: { name: "primary", version: 1 } });
    return versions.publish({ agentProfileId: "assistant", contentHash: "hash", name: "助手", description: "", instructions: ["Be helpful."], modelId: model.reference,
      toolPolicy: { allowedToolIds: [] }, skillPolicy: { bindings: [] }, outputSchema: { type: "string" }, createdBy: "alice", releaseNotes: "", createdAt: 1 });
  });
  return { service, repository, database, models, versions, version, input: { title: "会话", agentProfileId: version.agentProfileId, agentVersionId: version.id } };
}
describe("M3 个人私有与显式组织共享会话", () => {
  it("缺省私有，管理员也不能读取其他成员私聊；跨组织/issuer 均隐藏", () => {
    const { service, input } = fixture();
    const session = as("alice", () => service.create(input));
    expect(session).toMatchObject({ visibility: "private", createdBy: "alice", revision: 0 });
    for (const [subject, tenant, issuer] of [["bob", "alpha", "https://id.example"], ["alice", "beta", "https://id.example"], ["alice", "alpha", "https://other.example"]]) {
      as(subject, () => {
        expect(service.list().sessions).toEqual([]);
        expect(() => service.get(session.id)).toThrowError(expect.objectContaining({ statusCode: 404 }));
      }, ["admin"], tenant, issuer);
    }
  });
  it("只有创建者可以共享、收回和删除，共享只在当前组织内生效，revision 阻止陈旧切换", () => {
    const { service, input } = fixture(); const session = as("alice", () => service.create(input));
    const shared = as("alice", () => service.changeVisibility(session.id, { expectedRevision: 0, visibility: "organization" }));
    expect(shared).toMatchObject({ visibility: "organization", revision: 1 });
    as("bob", () => {
      expect(service.get(session.id).createdBy).toBe("alice");
      expect(() => service.changeVisibility(session.id, { expectedRevision: 1, visibility: "private" })).toThrowError(expect.objectContaining({ statusCode: 403 }));
      expect(() => service.remove(session.id, { expectedRevision: 1 })).toThrowError(expect.objectContaining({ statusCode: 403 }));
    });
    as("alice", () => {
      expect(() => service.changeVisibility(session.id, { expectedRevision: 0, visibility: "private" })).toThrowError(expect.objectContaining({ statusCode: 409 }));
      service.changeVisibility(session.id, { expectedRevision: 1, visibility: "private" });
    });
    as("bob", () => expect(() => service.get(session.id)).toThrowError(expect.objectContaining({ statusCode: 404 })));
    as("alice", () => { service.remove(session.id, { expectedRevision: 2 }); expect(service.list().sessions).toEqual([]); });
  });
  it("不接受自报 owner、租户、Memory 和能力；必须绑定本组织固定且无工具的 Agent 版本", () => {
    const { service, input } = fixture();
    as("alice", () => {
      for (const key of ["tenantId", "createdBy", "ownerId", "resourceId", "threadId", "agent", "visibility"]) {
        expect(() => service.create({ ...input, [key]: "forged" })).toThrowError(expect.objectContaining({ statusCode: 400 }));
      }
      expect(() => service.create({ ...input, agentVersionId: "missing" })).toThrowError(expect.objectContaining({ statusCode: 404 }));
    });
    as("mallory", () => expect(() => service.create(input)).toThrowError(expect.objectContaining({ statusCode: 404 })), ["admin"], "beta");
    as("alice", () => expect(() => service.create(input)).toThrowError(expect.objectContaining({ code: "PERMISSION_DENIED" })), ["viewer"]);
  });
  it("修复前已发布的超额指令版本不能再创建会话，旧会话执行回调也拒绝", () => {
    const { service, database, versions, version, input } = fixture();
    as("alice", () => {
      const legacy = versions.publish({ ...version, instructions: ["中".repeat(2000)], contentHash: "oversized" });
      expect(() => service.create({ ...input, agentVersionId: legacy.id })).toThrowError(expect.objectContaining({ code: "AGENT_CONTEXT_LIMIT", statusCode: 413 }));
      // 模拟修复前产品库已存在的会话，不修改不可变版本本身。
      database.database.prepare(`insert into organization_sessions
        (issuer,tenant_id,id,created_by,visibility,revision,title,agent_profile_id,agent_version_id,created_at,updated_at,expires_at)
        values (?,?,?,'alice','private',0,'legacy',?,?,1,1,?)`).run("https://id.example", "alpha", "legacy-chat", legacy.agentProfileId, legacy.id, Date.now()+60_000);
      expect(() => service.execution("legacy-chat")).toThrowError(expect.objectContaining({ code: "AGENT_CONTEXT_LIMIT", statusCode: 413 }));
    });
  });
  it("会话成功审计失败则回滚，删除仅软删除供后续 Memory 清理，已删引用不可恢复共享", () => {
    const { service, input, database } = fixture();
    as("alice", () => {
      database.database.exec("create trigger reject_session_audit before insert on organization_audit_events when new.phase='succeeded' begin select raise(abort,'audit unavailable'); end;");
      expect(() => service.create(input)).toThrow();
      expect(service.list().sessions).toEqual([]);
      database.database.exec("drop trigger reject_session_audit;");
      const session = service.create(input); service.remove(session.id, { expectedRevision: 0 });
      expect(database.database.prepare("select deleted_at from organization_sessions where id=?").get(session.id)).toMatchObject({ deleted_at: expect.any(Number) });
      expect(() => service.changeVisibility(session.id, { expectedRevision: 1, visibility: "organization" })).toThrowError(expect.objectContaining({ statusCode: 404 }));
    });
  });
});
