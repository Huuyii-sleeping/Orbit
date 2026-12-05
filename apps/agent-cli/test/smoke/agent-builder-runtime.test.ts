import { randomUUID } from "node:crypto";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { expect, it, vi } from "vitest";
import { MastraAgentBuilderAdapter } from "../../src/mastra/builder/agent-builder-adapter.js";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { createOrbitMastraMemory } from "../../src/mastra/memory/factory.js";
import { startModelProvider } from "../fixtures/model-provider.js";
import type { AgentBuilderEvent, AgentBuilderTurnInput } from "@orbit/runtime-contracts";

for (const protocol of ["openai-compatible", "openai", "anthropic", "google", "deepseek"]) {
  it(`${protocol}：内置 Skill、真实工具循环与 Memory 处理方案修改，隔离宿主工具`, async () => {
    const provider = await startModelProvider({ text: () => "配置完成 fixture-key", tool: { name: "update_agent_plan", input: { name: "技术翻译", preferences: "简洁中文" } } });
    const storage = new InMemoryStore({ id: randomUUID() });
    const mastra = new Mastra({ storage, logger: new ConsoleLogger({ name: "builder", level: LogLevel.ERROR }) });
    const memory = createOrbitMastraMemory(storage);
    const deleteThread = vi.spyOn(memory, "deleteThread");
    const createAdapter = (baseUrl: string) => new MastraAgentBuilderAdapter({ mastra, memory, catalog: new ModelCatalog({ env: { TEST_KEY: "fixture-key" }, config: { providers: { fixture: { provider: protocol, baseUrl, apiKeyEnv: "TEST_KEY" } } } }), policy: { selectModel: async (_role, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: vi.fn(), finalizeUsage: vi.fn() } });
    const adapter = createAdapter(provider.baseUrl);
    const input: AgentBuilderTurnInput = { sessionId: randomUUID(), turnId: randomUUID(), modelId: "fixture/test-model", message: "改名和偏好", history: [{ id: "m1", role: "user", content: "只做英文译中文", at: 1 }, { id: "m2", role: "assistant", content: "请说明偏好", at: 2 }], plan: { name: "翻译", description: "翻译文档", systemPrompt: "只翻译，不解释。", preferences: "", modelId: "fixture/test-model", skillIds: [] }, catalog: { models: [{ reference: "fixture/test-model", name: "QA" }], skills: [] } };
    const events: AgentBuilderEvent[] = [];
    try {
      const result = await adapter.turn(input, event => events.push(event), new AbortController().signal);
      expect(result.plan).toEqual({ ...input.plan, name: "技术翻译", preferences: "简洁中文" });
      expect(result.text).toBe("配置完成 [REDACTED]");
      expect(events.filter(event => event.type === "text").map(event => event.delta).join("")).toBe(result.text);
      expect(result.skillVersion).toBe("agent-authoring@1.0.0");
      expect(Object.keys(mastra.listAgents())).toHaveLength(0);
      expect(deleteThread).toHaveBeenCalledWith(`builder:${input.sessionId}:${input.turnId}`);
      expect(events.some(event => event.type === "operation" && event.operation.fields.includes("name"))).toBe(true);
      expect(provider.requests).toHaveLength(2);
      const body = JSON.stringify(provider.requests[0]!.body);
      expect(body).toContain("只做英文译中文");expect(body).toContain("先理解，再修改");
      expect(body).toContain("update_agent_plan");expect(body).not.toContain("subagent_spawn");expect(body).not.toContain("bash");
      provider.state.hold = true;
      const controller = new AbortController();
      const pending = adapter.turn({ ...input, turnId: randomUUID() }, () => {}, controller.signal);
      const failed = expect(pending).rejects.toThrow();
      await vi.waitFor(() => expect(provider.requests.length).toBe(3));controller.abort();await failed;
      expect(Object.keys(mastra.listAgents())).toHaveLength(0);
      provider.state.hold = false;
      provider.state.statusCode = 403;
      provider.state.errorMessage = "Rejected Authorization Bearer fixture-key";
      let failure = "";
      try { await adapter.turn({ ...input, turnId: randomUUID() }, () => {}, new AbortController().signal); }
      catch (error) { failure = error instanceof Error ? error.message : String(error); }
      expect(failure).not.toBe("");
      expect(failure).not.toContain("fixture-key");
      expect(Object.keys(mastra.listAgents())).toHaveLength(0);
      const invalidProvider = await startModelProvider({ tool: { name: "update_agent_plan", input: { skillIds: ["nonexistent-skill"] } } });
      try {
        const invalid = await createAdapter(invalidProvider.baseUrl).turn({ ...input, turnId: randomUUID() }, () => {}, new AbortController().signal);
        expect(invalid.plan).toEqual(input.plan);
        expect(invalid.operations).toContainEqual(expect.objectContaining({ status: "failed", tool: "update_agent_plan" }));
        expect(Object.keys(mastra.listAgents())).toHaveLength(0);
      } finally { await invalidProvider.close(); }
      const unauthorized = await startModelProvider({ tool: { name: "update_agent_plan", input: { allowedToolIds: ["bash"], apiKey: "injected" } } });
      try {
        const rejected = await createAdapter(unauthorized.baseUrl).turn({ ...input, turnId: randomUUID() }, () => {}, new AbortController().signal);
        expect(rejected.plan).toEqual(input.plan);
        expect(rejected.operations.some(operation => operation.status === "succeeded" && operation.tool === "update_agent_plan")).toBe(false);
      } finally { await unauthorized.close(); }
      const oversized = await startModelProvider({ textOnly: true, text: () => "x".repeat(20_001) });
      try {
        await expect(createAdapter(oversized.baseUrl).turn({ ...input, turnId: randomUUID() }, () => {}, new AbortController().signal)).rejects.toThrow("回复过长");
        expect(Object.keys(mastra.listAgents())).toHaveLength(0);
      } finally { await oversized.close(); }
    } finally { await mastra.shutdown();await provider.close(); }
  }, 15_000);
}
