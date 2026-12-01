import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { runWithServiceTenant } from "@orbit/service-auth";
import { runWithSessionMemory, sessionMemoryBinding } from "@orbit/service-auth/sessions";
import { LibSQLStore } from "@mastra/libsql";
import { OrganizationChatService } from "../../../src/services/organization-chat-service.js";
import { createOrbitMastraMemory } from "../../../src/mastra/memory/factory.js";
import { MastraMemoryRuntimeAdapter } from "../../../src/mastra/memory/memory-runtime-adapter.js";
import { OrganizationChatStore } from "../../../src/services/organization-chat-store.js";

const stores: LibSQLStore[] = [];
afterEach(async () => { for (const store of stores.splice(0)) await store.close(); });
const tenant = { issuer: "https://id.example", tenantId: "alpha", subject: "alice" };
const session = { id: "chat", title: "聊天", createdBy: "alice", visibility: "private" as "private" | "organization", revision: 0,
  agentProfileId: "agent", agentVersionId: "version", createdAt: 1, updatedAt: 1, instructions: ["Assistant"], modelReference: `org-connection:${randomUUID()}` };
async function fixture() {
  const storage = new LibSQLStore({ id: randomUUID(), url: ":memory:" }); stores.push(storage); await storage.init();
  const memory = new MastraMemoryRuntimeAdapter(createOrbitMastraMemory(storage), { persistenceEnabled: false });
  let visible = true;
  const access = { get: vi.fn(async () => { if (!visible) throw Object.assign(new Error("hidden"), { code: "SESSION_NOT_FOUND", statusCode: 404 }); return session; }) };
  const generateText = vi.fn(async (input) => { input.onDelta("hello"); return { text: "hello" }; });
  const store = new OrganizationChatStore({ persistenceEnabled: false });
  const service = new OrganizationChatService({ memory, access, models: { generateText }, store });
  return { service, access, memory, store, generateText, hide: () => { visible = false; } };
}
async function done(service: OrganizationChatService, id: string) {
  let result = await service.getRun(session.id, id);
  await vi.waitFor(async () => { result = await service.getRun(session.id, id); expect(result.status).not.toMatch(/running|committing/); });
  return result;
}
describe("组织聊天的幂等、并发、Memory 与取消", () => {
  it("相同幂等键重连不执行第二次，内容变化冲突，历史消息参与后续推理", async () => {
    const { service, generateText } = await fixture();
    await runWithServiceTenant(tenant, async () => {
      const command = { idempotencyKey: "request-1", message: "first" };
      const [one, two] = await Promise.all([service.send(session.id, command), service.send(session.id, command)]);
      expect(one.id).toBe(two.id); expect((await done(service, one.id)).status).toBe("succeeded");
      expect(generateText).toHaveBeenCalledTimes(1);
      await expect(service.send(session.id, { ...command, message: "different" })).rejects.toMatchObject({ code: "SESSION_IDEMPOTENCY_CONFLICT" });
      const next = await service.send(session.id, { idempotencyKey: "request-2", message: "second" }); await done(service, next.id);
      expect(generateText.mock.calls[1]![0].messages.map((message) => message.content)).toEqual(["first", "hello", "second"]);
      expect((await service.history(session.id)).messages.map((message) => message.content)).toEqual(["first", "hello", "second", "hello"]);
    });
  });
  it("挂起调用独占会话；取消释放锁并不写半个回合；收回共享后不返回最终文本", async () => {
    const { service, generateText, hide } = await fixture();
    generateText.mockImplementationOnce(async (input) => new Promise((_resolve, reject) => input.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })));
    await runWithServiceTenant(tenant, async () => {
      const run = await service.send(session.id, { idempotencyKey: "hold", message: "hello" });
      await vi.waitFor(() => expect(generateText).toHaveBeenCalled());
      await expect(service.send(session.id, { idempotencyKey: "other", message: "race" })).rejects.toMatchObject({ code: "SESSION_BUSY" });
      expect((await service.cancel(session.id, run.id)).status).toBe("cancelled");
      expect((await service.history(session.id)).messages).toEqual([]);
      generateText.mockImplementationOnce(async () => { hide(); return { text: "must not persist" }; });
      await service.send(session.id, { idempotencyKey: "revoke", message: "hello" });
      await vi.waitFor(() => expect(generateText).toHaveBeenCalledTimes(2));
      await expect(service.history(session.id)).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    });
  });
  it("执行与订阅分离，事件重放只返回游标之后的数据；清理删除 Memory 与事件", async () => {
    const { service, memory } = await fixture();
    await runWithServiceTenant(tenant, async () => {
      const run = await service.send(session.id, { idempotencyKey: "events", message: "hello" }); await done(service, run.id);
      const events = await service.events(session.id, run.id, 0); expect(events.at(-1)?.type).toBe("run.final");
      const cursor = events[0]!.id; expect((await service.events(session.id, run.id, cursor)).every((event) => event.id > cursor)).toBe(true);
      await service.purge(session.id);
      await runWithSessionMemory(session, async () => expect((await memory.listThreads(sessionMemoryBinding(tenant, session.id))).items).toEqual([]));
      await expect(service.getRun(session.id, run.id)).rejects.toMatchObject({ code: "SESSION_RUN_NOT_FOUND" });
      await expect(service.send(session.id, { idempotencyKey: "late-after-delete", message: "must not recreate" })).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    });
  });
  it("重启遗留 running 明确失败且不自动推理，committing 使用确定性消息 ID 恢复提交", async () => {
    const { service, store, memory, generateText } = await fixture();
    await runWithServiceTenant(tenant, async () => {
      const interrupted = await store.claim(session, { idempotencyKey: "interrupted", message: "do not repeat" });
      expect(await service.getRun(session.id, interrupted.run.id)).toMatchObject({ status: "failed", error: { code: "SESSION_INTERRUPTED" } });
      const committing = await store.claim(session, { idempotencyKey: "committing", message: "durable question" });
      await runWithSessionMemory(session, () => memory.createThread({ ...sessionMemoryBinding(tenant, session.id), id: committing.run.sourceThreadId }));
      await store.update(session.id, committing.run.id, (run) => { run.status = "committing"; run.text = "durable answer"; });
      expect(await service.getRun(session.id, committing.run.id)).toMatchObject({ status: "succeeded", text: "durable answer" });
      await service.getRun(session.id, committing.run.id);
      expect((await service.history(session.id)).messages.map((message) => message.content)).toEqual(["durable question", "durable answer"]);
      expect(generateText).not.toHaveBeenCalled();
    });
  });
  it("摘要切换保留最近完整回合，重复幂等压缩不新增推理，清理覆盖原始与摘要线程", async () => {
    const { service, memory, generateText } = await fixture();
    await runWithServiceTenant(tenant, async () => {
      for (let i = 0; i < 3; i++) { const run = await service.send(session.id, { idempotencyKey: `round-${i}`, message: "long context ".repeat(30) }); await done(service, run.id); }
      const compact = await service.compact(session.id, { idempotencyKey: "summary", keepRecent: 2 });
      expect((await done(service, compact.id)).status).toBe("succeeded");
      expect((await service.history(session.id)).messages).toHaveLength(2);
      expect((await service.history(session.id)).summary).toBe("hello");
      expect((await service.compact(session.id, { idempotencyKey: "summary", keepRecent: 2 })).id).toBe(compact.id);
      expect(generateText).toHaveBeenCalledTimes(4);
      await service.purge(session.id);
      await runWithSessionMemory(session, async () => expect((await memory.listThreads(sessionMemoryBinding(tenant, session.id))).items).toEqual([]));
    });
  });
});
