import { afterEach, describe, expect, it, vi } from "vitest";
import { runWithServiceTenant } from "@orbit/service-auth";
import { SopDatabase } from "../../../src/storage/sop-database.js";
import { OrganizationSessionsRepository } from "../../../src/sessions/organization-sessions.repository.js";
import { OrganizationSessionCleanupService } from "../../../src/sessions/organization-session-cleanup.service.js";

const databases: SopDatabase[] = [];
afterEach(() => { vi.restoreAllMocks(); databases.splice(0).forEach((db) => db.onModuleDestroy()); });
describe("会话保留期和 tombstone 清理", () => {
  it("已过期的会话不可访问，Agent 故障保留清理意图，重建服务可继续完成 Memory 清理", async () => {
    const db = new SopDatabase({ sopDatabasePath: ":memory:", requireTenantContext: true }); databases.push(db);
    const repository = new OrganizationSessionsRepository(db);
    db.database.prepare("insert into agent_profiles values(?,?,?,?,?,?,?)").run("issuer", "tenant", "agent", 0, "{}", 1, 1);
    db.database.prepare(`insert into agent_versions(id,agent_profile_id,version,content_hash,name,description,snapshot_json,created_by,release_notes,created_at,issuer,tenant_id)
      values('version','agent',1,'hash','name','','{}','alice','',1,'issuer','tenant')`).run();
    const identity = { issuer: "issuer", tenantId: "tenant", subject: "alice" };
    const clock = vi.spyOn(Date, "now"); const now = Date.now(); clock.mockReturnValue(now - 31 * 86_400_000);
    const session = runWithServiceTenant(identity, () => repository.create({ title: "expired", agentProfileId: "agent", agentVersionId: "version" }));
    clock.mockReturnValue(now);
    runWithServiceTenant(identity, () => {
      expect(repository.list().sessions).toEqual([]);
      expect(() => repository.get(session.id)).toThrowError(expect.objectContaining({ statusCode: 404 }));
    });
    const proxyJson = vi.fn().mockResolvedValueOnce({ ok: false, status: 503, body: {} }).mockResolvedValue({ ok: true, status: 200, body: { ok: true } });
    const agent = { proxyJson };
    await new OrganizationSessionCleanupService(repository, agent as never).sweep();
    expect(repository.cleanupCandidates()).toHaveLength(1);
    await new OrganizationSessionCleanupService(repository, agent as never).sweep();
    expect(repository.cleanupCandidates()).toHaveLength(0);
    expect(proxyJson).toHaveBeenLastCalledWith({ method: "DELETE", pathname: `/organization-chat/${session.id}` });
  });
});
