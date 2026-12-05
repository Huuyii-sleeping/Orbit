import { AgentProfileRepository } from "../../../src/agents/agent-profile.repository.js";
import { SopDatabase } from "../../../src/storage/sop-database.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LocalStoreService } from "../../../src/storage/local-store.service.js";
import { AgentProfileService } from "../../../src/agents/agent-profile.service.js";
import type { SkillRegistryItem } from "../../../src/skills/skill-types.js";
import { AgentBuilderService } from "../../../src/agent-builder/agent-builder.service.js";

const terminology: SkillRegistryItem = { id: "terminology", name: "术语", installed: true, version: "1.0.0", sourceType: "builtin", registrySource: "local", description: "术语规则", summary: "术语规则", category: "text", provider: "local", runtime: "prompt", permissions: [], updatedAt: "2026-12-01", maturity: "stable", tags: [], entry: "SKILL.md", publisher: { id: "local", name: "local", verified: false }, downloads: 0, rating: null, packageSha256: "", deprecated: false, status: "installed", installedVersion: "1.0.0", installedAt: 1, availableVersion: "1.0.0", previousInstalledVersion: "", validationErrors: [] };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "orbit-builder-"));
  const store = new LocalStoreService({ filePath: join(root, "state.json") });
  cleanup.push(async () => { store.onModuleDestroy(); await rm(root, { recursive: true, force: true }); });
  const skills = { listSkills: vi.fn<() => Promise<SkillRegistryItem[]>>(async () => []) };
  const database = new SopDatabase({ sopDatabasePath: ":memory:" });
  cleanup.push(async () => { database.onModuleDestroy(); });
  const agents = new AgentProfileService(new AgentProfileRepository(store, database), skills);
  const service = new AgentBuilderService(store, agents, skills);
  return { root, store, agents, service, skills };
}
it("多轮方案先保存到会话，创建后反复修改同一张卡片并可重新读取", async () => {
  const { service, agents, store } = await fixture();
  let session = await service.create({ modelId: "connection:test" });
  session = await service.updatePlan(session.id, session.revision, { ...session.plan, name: "翻译", systemPrompt: "翻译为中文，保留术语。", preferences: "语气简洁" });
  expect(await agents.listAgents()).toHaveLength(0);
  session = await service.apply(session.id, session.revision);
  const id = session.agentId;
  expect((await agents.listAgents())[0]!.systemPrompt).toContain("语气简洁");
  session = await service.apply(session.id, session.revision);
  expect(await agents.listAgents()).toHaveLength(1);
  session = await service.updatePlan(session.id, session.revision, { ...session.plan, name: "术语翻译" });
  session = await service.apply(session.id, session.revision);
  expect(session.agentId).toBe(id);
  expect((await agents.listAgents())[0]!.name).toBe("术语翻译");
  const restored = new AgentBuilderService(store, agents, { listSkills: async () => [] });
  expect((await restored.get(session.id)).plan.name).toBe("术语翻译");
  const reopened = await service.create({ modelId: "connection:test", agentId: id });
  expect(reopened.plan.preferences).toBe("语气简洁");
  expect(reopened.plan.systemPrompt).not.toContain("行为偏好");
});
it("人工修改发生后禁止助手覆盖，保留会话里的设计", async () => {
  const { service, agents } = await fixture();
  const agent = await agents.createAgent({ name: "原卡片", systemPrompt: "原职责" });
  let session = await service.create({ modelId: "connection:test", agentId: agent.id });
  session = await service.updatePlan(session.id, session.revision, { ...session.plan, name: "AI 修改" });
  await agents.updateAgent(agent.id, { revision: agent.revision, name: "人工修改" });
  await expect(service.apply(session.id, session.revision)).rejects.toMatchObject({ code: "BUILDER_CONFLICT" });
  expect((await agents.getAgent(agent.id))!.name).toBe("人工修改");
  expect((await service.get(session.id)).plan.name).toBe("AI 修改");
});
it("拒绝虚构 Skill 和多余参数，旧 revision 不可覆盖新方案", async () => {
  const { service } = await fixture();
  const session = await service.create({ modelId: "connection:test" });
  await expect(service.updatePlan(session.id, session.revision, { ...session.plan, skillIds: ["invented"] })).rejects.toThrow();
  await expect(service.updatePlan(session.id, session.revision, { ...session.plan, apiKey: "invalid" })).rejects.toThrow();
  await service.updatePlan(session.id, session.revision, { ...session.plan, name: "新方案" });
  await expect(service.updatePlan(session.id, session.revision, session.plan)).rejects.toMatchObject({ code: "BUILDER_CONFLICT" });
});

it("卡片已写入但会话回写中断时，恢复只确认已存在配置而不重复写入", async () => {
  const { service, agents } = await fixture();
  let session = await service.create({ modelId: "connection:test" });
  session = await service.updatePlan(session.id, session.revision, { ...session.plan, name: "翻译", systemPrompt: "翻译英文" });
  const saved = await agents.createAgent({ name: session.plan.name, systemPrompt: session.plan.systemPrompt, configuration: { modelId: session.plan.modelId }, skills: [] }, session.agentId);
  session = await service.apply(session.id, session.revision);
  expect(session.agentRevision).toBe(saved.revision);
  expect(await agents.listAgents()).toHaveLength(1);
  session = await service.updatePlan(session.id, session.revision, { ...session.plan, name: "更新名称" });
  const updated = await agents.updateAgent(saved.id, { revision: saved.revision, name: session.plan.name });
  session = await service.apply(session.id, session.revision);
  expect(session.agentRevision).toBe(updated!.revision);
  expect(await agents.listAgents()).toHaveLength(1);
});

it("对话移除全部 Skill 必须清除实际卡片绑定，不能只更新会话", async () => {
  const { service, agents, skills } = await fixture();
  skills.listSkills.mockResolvedValue([terminology]);
  const agent = await agents.createAgent({ name: "翻译", systemPrompt: "翻译英文", skillIds: ["terminology"] });
  let session = await service.create({ modelId: "connection:test", agentId: agent.id });
  session = await service.updatePlan(session.id, session.revision, { ...session.plan, skillIds: [] });
  session = await service.apply(session.id, session.revision);
  const saved = await agents.getAgent(agent.id);
  expect(saved?.skillIds).toEqual([]);
  expect(saved?.skills).toEqual([]);
  expect(session.appliedPlan?.skillIds).toEqual([]);
});

it("两个设计会话并发修改同一卡片时仅一个成功，其他方案仍保留", async () => {
  const { service, agents } = await fixture();
  const agent = await agents.createAgent({ name: "原卡片", systemPrompt: "原职责" });
  const sessions = await Promise.all([service.create({ modelId: "m", agentId: agent.id }), service.create({ modelId: "m", agentId: agent.id })]);
  const edited = await Promise.all(sessions.map((s, i) => service.updatePlan(s.id, s.revision, { ...s.plan, name: `编辑${i}` })));
  const results = await Promise.allSettled(edited.map(s => service.apply(s.id, s.revision)));
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
  expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "BUILDER_CONFLICT" } });
  expect((await agents.listAgents())).toHaveLength(1);
  for (const s of edited) expect((await service.get(s.id)).plan.name).toBe(s.plan.name);
});
it("删除的目标不被恢复成新卡片，已授予工具和输出模式不因 AI 修改而丢失", async () => {
  const { service, agents } = await fixture();
  const agent = await agents.createAgent({ name: "原卡片", systemPrompt: "原职责", configuration: { allowedToolIds: ["read_file"], outputMode: "native" } });
  let s = await service.create({ modelId: "m", agentId: agent.id });
  s = await service.updatePlan(s.id, s.revision, { ...s.plan, name: "新名称" });
  s = await service.apply(s.id, s.revision);
  expect((await agents.getAgent(agent.id))?.configuration).toMatchObject({ allowedToolIds: ["read_file"], outputMode: "native" });
  await agents.deleteAgent(agent.id);
  await expect(service.apply(s.id, s.revision)).rejects.toMatchObject({ code: "BUILDER_CONFLICT" });
  expect(await agents.listAgents()).toHaveLength(0);
});

it.each([2, 3])("apply 第 %d 次读取时 Skill 被卸载，应拒绝保存而不虚报成功", async removeAt => {
  const { service, agents, skills } = await fixture();
  skills.listSkills.mockResolvedValue([terminology]);
  const agent = await agents.createAgent({ name: "翻译", systemPrompt: "翻译英文", skillIds: [terminology.id] });
  const session = await service.create({ modelId: "connection:test", agentId: agent.id });
  let reads = 0;
  skills.listSkills.mockImplementation(async () => ++reads === removeAt ? [] : [terminology]);
  await expect(service.apply(session.id, session.revision)).rejects.toMatchObject({ code: "BUILDER_INVALID" });
  expect((await agents.getAgent(agent.id))?.revision).toBe(agent.revision);
  expect((await service.get(session.id)).revision).toBe(session.revision);
});
