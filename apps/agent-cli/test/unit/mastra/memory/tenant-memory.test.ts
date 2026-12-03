import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { LibSQLStore } from "@mastra/libsql";
import { runWithServiceTenant } from "@orbit/service-auth";
import { runWithSessionMemory, sessionMemoryBinding } from "@orbit/service-auth/sessions";
import { createOrbitMastraMemory } from "../../../../src/mastra/memory/factory.js";
import { MastraMemoryRuntimeAdapter } from "../../../../src/mastra/memory/memory-runtime-adapter.js";

const stores: LibSQLStore[] = [];
afterEach(async () => { for (const store of stores.splice(0)) await store.close(); });
const tenant = { issuer: "https://id.example", tenantId: "alpha", subject: "alice" };
const session = { id: "session-a", createdBy: "alice", visibility: "private" as const };
async function fixture() {
  const store = new LibSQLStore({ id: randomUUID(), url: ":memory:" }); stores.push(store); await store.init();
  return new MastraMemoryRuntimeAdapter(createOrbitMastraMemory(store), { persistenceEnabled: false });
}
describe("M3 Memory 的可信会话边界", () => {
  it("只有可信租户仍不能读取本机/自报 owner 的 Memory，必须先建立获准会话范围", async () => {
    const memory = await fixture(); const local = { ownerId: "local-owner", resourceId: "local-resource", threadId: "local-thread" };
    await memory.createThread({ ...local, id: local.threadId });
    await runWithServiceTenant(tenant, async () => {
      await expect(memory.getThread(local)).rejects.toMatchObject({ code: "SESSION_MEMORY_SCOPE_REQUIRED" });
      await expect(memory.listThreads(local)).rejects.toMatchObject({ code: "SESSION_MEMORY_SCOPE_REQUIRED" });
      await expect(memory.deleteThread(local)).rejects.toMatchObject({ code: "SESSION_MEMORY_SCOPE_REQUIRED" });
    });
  });
  it("相同逻辑 thread/message ID 在不同组织、issuer 和会话下独立，不会覆盖其他会话", async () => {
    const memory = await fixture();
    const identities = [tenant, { ...tenant, tenantId: "beta" }, { ...tenant, issuer: "https://other.example" }];
    for (const identity of identities) await runWithServiceTenant(identity, () => runWithSessionMemory(session, async () => {
      const binding = sessionMemoryBinding(identity, session.id);
      await memory.createThread({ ...binding, id: "same-thread" });
      await memory.appendMessages({ ...binding, threadId: "same-thread", messages: [{ id: "same-message", role: "user", content: `${identity.issuer}/${identity.tenantId}`, metadata: {} }] });
      expect((await memory.listMessages({ ...binding, threadId: "same-thread" })).items.map((message) => message.content)).toEqual([`${identity.issuer}/${identity.tenantId}`]);
    }));
    await runWithServiceTenant(tenant, () => runWithSessionMemory({ ...session, id: "session-b" }, async () => {
      const binding = sessionMemoryBinding(tenant, "session-b");
      await memory.createThread({ ...binding, id: "same-thread" });
      await memory.appendMessages({ ...binding, threadId: "same-thread", messages: [{ id: "same-message", role: "user", content: "another session", metadata: {} }] });
    }));
    await runWithServiceTenant(tenant, () => runWithSessionMemory(session, async () => {
      const binding = sessionMemoryBinding(tenant, session.id);
      const messages = (await memory.listMessages({ ...binding, threadId: "same-thread" })).items;
      expect(messages[0]?.content).toBe("https://id.example/alpha");
      const compacted = await memory.compactThread({ ...binding, threadId: "same-thread", summary: "summary", retainedMessageIds: messages.map((message) => message.id) });
      expect((await memory.listMessages({ ...binding, threadId: compacted.id })).items[0]?.content).toBe("https://id.example/alpha");
      await memory.deleteThread({ ...binding, threadId: compacted.id });
      expect(await memory.getThread({ ...binding, threadId: compacted.id })).toBeNull();
      expect((await memory.listMessages({ ...binding, threadId: "same-thread" })).items).toHaveLength(1);
    }));
  });
  it("私有会话不能借给同组织其他成员；显式共享后可访问，但仍不能伪造 resource 或嵌套切换租户", async () => {
    const memory = await fixture(); const bob = { ...tenant, subject: "bob" };
    runWithServiceTenant(bob, () => expect(() => runWithSessionMemory(session, () => {})).toThrowError(expect.objectContaining({ code: "SESSION_MEMORY_SCOPE_REQUIRED" })));
    const shared = { ...session, visibility: "organization" as const }; const binding = sessionMemoryBinding(tenant, session.id);
    await runWithServiceTenant(tenant, () => runWithSessionMemory(shared, () => memory.createThread({ ...binding, id: "shared-thread" })));
    await runWithServiceTenant(bob, () => runWithSessionMemory(shared, async () => {
      expect(await memory.getThread({ ...binding, threadId: "shared-thread" })).not.toBeNull();
      await expect(memory.getThread({ ...binding, resourceId: "forged", threadId: "shared-thread" })).rejects.toMatchObject({ code: "SESSION_MEMORY_SCOPE_REQUIRED" });
      await runWithServiceTenant({ ...bob, tenantId: "beta" }, () => expect(memory.getThread({ ...binding, threadId: "shared-thread" })).rejects.toMatchObject({ code: "SESSION_MEMORY_SCOPE_REQUIRED" }));
    }));
  });
});
