import { describe, it, expect, vi } from "vitest";
import { runWithServiceTenant } from "@orbit/service-auth";
import { MastraAgentRuntimeAdapter } from "../../../../src/mastra/adapters/agent-runtime-adapter.js";
import { MastraAgentRunRepository } from "../../../../src/mastra/storage/agent-run-repository.js";

describe("M3 旧 Agent Runtime 的租户拒绝边界", () => {
  it("运行查询、重用、订阅和取消在读取任何本机持久化前拒绝", async () => {
    const runs = new MastraAgentRunRepository({ persistenceEnabled: false }); const read = vi.spyOn(runs, "get");
    const resolve = vi.fn(); const adapter = new MastraAgentRuntimeAdapter({ resolver: { sessionMemory: false, resolve }, runs, persistenceEnabled: false });
    const command = { agentId: "agent", agentVersion: "1", sessionId: "local-session", resourceId: "local-resource", threadId: "local-thread", runId: "known-local-run",
      messages: [], requestContext: {}, policy: { allowedToolIds: [], allowedSkillIds: [] } };
    await runWithServiceTenant({ issuer: "https://id.example", tenantId: "alpha", subject: "alice" }, async () => {
      await expect(adapter.generate(command)).rejects.toMatchObject({ code: "SESSION_SCOPE_REQUIRED" });
      await expect(adapter.getRun(command.runId)).rejects.toMatchObject({ code: "SESSION_SCOPE_REQUIRED" });
      await expect(adapter.cancel({ runId: command.runId })).rejects.toMatchObject({ code: "SESSION_SCOPE_REQUIRED" });
      expect(() => adapter.stream(command)).toThrowError(expect.objectContaining({ code: "SESSION_SCOPE_REQUIRED" }));
    });
    expect(read).not.toHaveBeenCalled(); expect(resolve).not.toHaveBeenCalled();
  });
});
