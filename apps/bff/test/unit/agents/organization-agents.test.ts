import { afterEach, describe, expect, it, vi } from "vitest";
import { SopDatabase } from "../../../src/storage/sop-database.js";
import { LocalStoreService } from "../../../src/storage/local-store.service.js";
import { AgentProfileRepository } from "../../../src/agents/agent-profile.repository.js";
import { SqliteAgentVersionRepository } from "../../../src/agents/sqlite-agent-version.repository.js";
import { OrganizationAgentsService } from "../../../src/agents/organization-agents.service.js";
import { OrganizationModelConnectionsRepository } from "../../../src/models/organization-model-connections.repository.js";
import { OrganizationSkillsService } from "../../../src/skills/organization-skills.service.js";
import { OrganizationSkillLifecycleRepository } from "../../../src/skills/organization-skill-lifecycle.repository.js";
import { OrganizationSkillsRepository } from "../../../src/skills/organization-skills.repository.js";
import { OrganizationSessionsService } from "../../../src/sessions/organization-sessions.service.js";
import { OrganizationSessionsRepository } from "../../../src/sessions/organization-sessions.repository.js";
import { runWithServiceTenant } from "@orbit/service-auth";
import { OrganizationOperationsService } from "../../../src/identity/organization-operations.service.js";
import { runWithOrganizationAuthorization } from "../../../src/identity/organization-authorization.js";
import { verifiedIdentityFromClaims } from "../../../src/identity/organization-claims.js";

const databases: SopDatabase[] = [];
afterEach(() => databases.splice(0).forEach((db) => db.onModuleDestroy()));
const as = <T>(roles: string[], operation: () => T, tenant = "alpha") => runWithOrganizationAuthorization(verifiedIdentityFromClaims({
  iss: "https://id.example", sub: "alice", organization: { org: { id: tenant } }, orbit_org_roles: { [tenant]: roles },
}), operation);
function fixture() {
  const db = new SopDatabase({ sopDatabasePath: ":memory:", requireTenantContext: true }); databases.push(db);
  const models = new OrganizationModelConnectionsRepository(db);
  const profiles = new AgentProfileRepository(new LocalStoreService({ filePath: "/unused-local-store.json" }), db);
  const versions = new SqliteAgentVersionRepository(db);
  const operations = new OrganizationOperationsService(db);
  const skillRepository = new OrganizationSkillsRepository(db);
  const skills = new OrganizationSkillsService(skillRepository, operations, true, new OrganizationSkillLifecycleRepository(db, skillRepository));
  const sessions = new OrganizationSessionsService(new OrganizationSessionsRepository(db), operations, versions, models, skills);
  const service = new OrganizationAgentsService(profiles, versions, operations, models, db, skills);
  const connection = as(["admin"], () => models.create({ name: "model", provider: "openai", modelId: "test", credential: { name: "primary", version: 1 } }));
  return { service, profiles, models, connection, db, skills, sessions, input: { name: "assistant", instructions: "Answer briefly", modelReference: connection.reference } };
}
describe("组织无工具 Agent 配置与发布", () => {
  it("组织技能哈希穿过草稿/发布/会话回调，升级不替换旧绑定且不授予工具权限", async () => {
    const { service, skills, sessions, input } = fixture();
    await as(["admin"], async () => {
      const makePackage = (version: string, marker: string) => ({ files: [
        { path: "SKILL.md", content: `---\nname: guide\ndescription: Guide\n---\n${marker}` },
        { path: "skill.json", content: JSON.stringify({ id: "guide", name: "Guide", version }) },
      ] });
      const original = skills.upload(makePackage("1.0.0", "ORIGINAL_GUIDE")); skills.publish(original.reference, { packageSha256: original.packageSha256 });
      const profile = await service.save({ ...input, skillReferences: [original.reference] });
      expect(profile.skills[0]?.packageSha256).toBe(original.packageSha256);
      const published = await service.publish(profile.id, { expectedRevision: 0 });
      expect(published.toolPolicy.allowedToolIds).toEqual([]);
      expect(published.skillPolicy.bindings[0]?.packageSha256).toBe(original.packageSha256);
      const session = sessions.create({ title: "guide", agentProfileId: profile.id, agentVersionId: published.id });
      const updated = skills.upload(makePackage("2.0.0", "UPDATED_GUIDE")); skills.publish(updated.reference, { packageSha256: updated.packageSha256 });
      await service.save({ ...input, expectedRevision: 0, skillReferences: [updated.reference] }, profile.id);
      // 内部回调只有受信租户身份，没有浏览器角色上下文，仍校验当前组织和固定哈希。
      const execution = runWithServiceTenant({ issuer: "https://id.example", tenantId: "alpha", subject: "alice" }, () => sessions.execution(session.id));
      expect(execution.instructions.join("\n")).toContain("ORIGINAL_GUIDE");
      expect(execution.instructions.join("\n")).not.toContain("UPDATED_GUIDE");
      expect(() => runWithServiceTenant({ issuer: "https://id.example", tenantId: "beta", subject: "alice" }, () => sessions.execution(session.id))).toThrow();
    });
  });
  it("停用阻止新运行但历史授权仍可用，发布的异步窗口与保存写入前都复查技能状态", async () => {
    const { service, skills, sessions, input, profiles } = fixture();
    await as(["admin"], async () => {
      const skill = skills.upload({ files: [
        { path: "SKILL.md", content: "---\nname: guide\ndescription: Guide\n---\nBe clear." },
        { path: "skill.json", content: JSON.stringify({ id: "guide", name: "Guide", version: "1.0.0" }) },
      ] }); skills.publish(skill.reference, { packageSha256: skill.packageSha256 });
      const profile = await service.save({ ...input, skillReferences: [skill.reference] });
      const version = await service.publish(profile.id, { expectedRevision: 0 });
      const session = sessions.create({ title: "chat", agentProfileId: profile.id, agentVersionId: version.id });
      const pending = service.publish(profile.id, { expectedRevision: 0 });
      const disabled = skills.transition(skill.reference, "disable", { expectedRevision: skills.get(skill.reference).revision });
      await expect(pending).rejects.toMatchObject({ code: "SKILL_UNAVAILABLE_FOR_USE" });
      expect(() => sessions.execution(session.id)).toThrowError(expect.objectContaining({ code: "SKILL_UNAVAILABLE_FOR_USE" }));
      expect(sessions.execution(session.id, "read").id).toBe(session.id);
      expect(() => sessions.create({ title: "blocked", agentProfileId: profile.id, agentVersionId: version.id })).toThrow();
      skills.transition(skill.reference, "restore", { expectedRevision: disabled.revision });
      const originalUpdate = profiles.update.bind(profiles);
      const spy = vi.spyOn(profiles, "update").mockImplementationOnce(async (change) => {
        skills.transition(skill.reference, "disable", { expectedRevision: skills.get(skill.reference).revision });
        return originalUpdate(change);
      });
      await expect(service.save({ ...input, skillReferences: [skill.reference] })).rejects.toMatchObject({ code: "SKILL_UNAVAILABLE_FOR_USE" });
      spy.mockRestore(); expect(await service.list()).toHaveLength(1);
    });
  });
  it("Agent 指令与技能分别合法但合计超出模型预算时，保存和发布均提前拒绝", async () => {
    const { service, skills, input, db } = fixture();
    await as(["admin"], async () => {
      const skill = skills.upload({ files: [
        { path: "SKILL.md", content: `---\nname: guide\ndescription: Guide\n---\n${"a".repeat(2600)}` },
        { path: "skill.json", content: JSON.stringify({ id: "guide", name: "Guide", version: "1.0.0" }) },
      ] });
      skills.publish(skill.reference, { packageSha256: skill.packageSha256 });
      const oversized = { ...input, instructions: "中".repeat(1300), skillReferences: [skill.reference] };
      await expect(service.save(oversized)).rejects.toMatchObject({ statusCode: 413, code: "AGENT_CONTEXT_LIMIT" });
      expect(await service.list()).toEqual([]);
      const profile = await service.save({ ...input, skillReferences: [skill.reference] });
      // 模拟修复前已保存的配置：发布端必须独立校验，不能只依赖新保存入口。
      const stored = { ...profile, systemPrompt: oversized.instructions };
      db.database.prepare("update agent_profiles set profile_json=? where id=?").run(JSON.stringify(stored), profile.id);
      await expect(service.publish(profile.id, { expectedRevision: 0 })).rejects.toMatchObject({ statusCode: 413, code: "AGENT_CONTEXT_LIMIT" });
      expect(service.listVersions(profile.id)).toEqual([]);
    });
  });
  it("编辑和发布权限分离，发布只读取服务端快照，不接受工具、技能或 createdBy 注入", async () => {
    const { service, input } = fixture();
    const profile = await as(["editor"], () => service.save(input));
    await expect(as(["publisher"], () => service.save(input))).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(as(["editor"], () => service.publish(profile.id, { expectedRevision: 0 }))).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const version = await as(["publisher"], () => service.publish(profile.id, { expectedRevision: 0 }));
    expect(version).toMatchObject({ createdBy: "alice", instructions: [input.instructions], modelId: input.modelReference, toolPolicy: { allowedToolIds: [] }, skillPolicy: { bindings: [] } });
    for (const key of ["tools", "skills", "createdBy", "tenantId"]) await expect(as(["admin"], () => service.save({ ...input, [key]: "forged" }))).rejects.toMatchObject({ statusCode: 400 });
    await expect(as(["admin"], () => service.publish(profile.id, { expectedRevision: 0, createdBy: "forged" }))).rejects.toMatchObject({ statusCode: 400 });
    expect(await as(["admin"], () => service.list(), "beta")).toEqual([]);
    await expect(as(["admin"], () => service.save(input), "beta")).rejects.toMatchObject({ statusCode: 404 });
  });
  it("hash 异步窗口中编辑或停用模型，发布不能悄悄固定过期配置", async () => {
    const { service, input, models, connection } = fixture();
    await as(["admin"], async () => {
      const profile = await service.save(input);
      const pending = service.publish(profile.id, { expectedRevision: 0 });
      await service.save({ ...input, expectedRevision: 0, instructions: "changed" }, profile.id);
      await expect(pending).rejects.toMatchObject({ code: "AGENT_REVISION_CONFLICT" });
      const revoked = service.publish(profile.id, { expectedRevision: 1 }); models.setDeleted(connection.id, 1, true);
      await expect(revoked).rejects.toMatchObject({ code: "MODEL_CONNECTION_DELETED" });
      expect(service.listVersions(profile.id)).toEqual([]);
    });
  });
  it("成功审计写入失败会回滚 Agent 配置", async () => {
    const { service, db, input } = fixture();
    await as(["admin"], async () => {
      db.database.exec("create trigger fail_agent_audit before insert on organization_audit_events when new.phase='succeeded' begin select raise(abort,'audit unavailable'); end;");
      await expect(service.save(input)).rejects.toThrow();
      expect(await service.list()).toEqual([]);
    });
  });
});
