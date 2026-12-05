import { AgentProfileRepository } from "../../../src/agents/agent-profile.repository.js";
import { SopDatabase } from "../../../src/storage/sop-database.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { LocalStoreService } from "../../../src/storage/local-store.service.js";
import { AgentProfileService } from "../../../src/agents/agent-profile.service.js";
import { AgentProxyService } from "../../../src/runtime-connection/agent-proxy.service.js";
import { AgentBuilderService } from "../../../src/agent-builder/agent-builder.service.js";
import type { AgentBuilderEvent, AgentBuilderSession, AgentBuilderTurnInput } from "@orbit/runtime-contracts";

it("摘要和完整历史一起持久化，重开后只转发未覆盖消息，失败与取消不提交候选", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-builder-memory-"));
  const path = join(root, "state.json");
  let store = new LocalStoreService({ filePath: path });
  const inputs: AgentBuilderTurnInput[] = [];
  let fail = false, cancel = false;
  const controller = new AbortController();
  const proxy = new AgentProxyService({ agentBaseUrl: "http://127.0.0.1:9999", fetchImpl: async (url, init) => {
    if (String(url).endsWith("/model-connections")) return Response.json({ connections: [{ reference: "qa", name: "QA" }], configuredModels: [] });
    const input: AgentBuilderTurnInput = JSON.parse(String(init?.body));inputs.push(input);
    const shouldSummarize = !input.memory && input.history.length >= 16;
    const memory = shouldSummarize ? { revision: 1, basedOnSessionRevision: input.sessionRevision, coveredThroughMessageId: input.history[7]!.id, summary: "保留 Orbit", confirmedConstraints: [{ text: "保留 Orbit", sourceMessageId: input.history[0]!.id }], openQuestions: [] } : input.memory;
    const included = shouldSummarize ? input.history.slice(8) : input.history;
    const result = { text: "已记录", plan: input.plan, operations: [], skillVersion: "v1", memory, contextSnapshot: { sessionRevision: input.sessionRevision, memoryRevision: memory?.revision ?? 0, coveredThroughMessageId: memory?.coveredThroughMessageId, includedMessageIds: included.map(m => m.id), estimatedInputTokens: 300, inputBudgetTokens: 9856, contextWindowTokens: 16000, outputReserveTokens: 2048, toolReserveTokens: 4096, estimator: "tokenx-1.3-margin-20pct", summaryCalls: shouldSummarize ? 1 : 0 } };
    if (cancel) controller.abort();
    return new Response(JSON.stringify(fail ? { type: "error", message: "摘要失败" } : { type: "result", result }) + "\n");
  } });
  const skills = { listSkills: async () => [] };
  const database = new SopDatabase({ sopDatabasePath: ":memory:" });
  const make = () => new AgentBuilderService(store, new AgentProfileService(new AgentProfileRepository(store, database), skills), skills, proxy);
  try {
    let service = make(), session = await service.create({ modelId: "qa" });
    const send = async (text: string, id: string) => {
      const events: AgentBuilderEvent[] = [];
      await service.turn(session.id, { revision: session.revision, modelId: "qa", message: text, turnId: id }, e => events.push(e), controller.signal);
      const final = events.at(-1);if (final?.type !== "session") throw new Error("missing session");session = final.session;
    };
    for (let i = 0; i < 9; i++) await send(i === 0 ? "保留 Orbit" : `需求${i}`, `t${i}`);
    expect(session.messages).toHaveLength(18);expect(session.memory?.coveredThroughMessageId).toBe("t3-reply");
    store.onModuleDestroy();store = new LocalStoreService({ filePath: path });service = make();
    session = await service.get(session.id);expect(session.memory?.confirmedConstraints[0]?.text).toBe("保留 Orbit");
    await send("继续调整", "t9");expect(inputs.at(-1)?.history).toHaveLength(10);
    expect(inputs.at(-1)?.history[0]?.id).toBe("t4");expect(session.messages).toHaveLength(20);
    const saved: AgentBuilderSession = structuredClone(session);
    fail = true;await expect(send("失败重试", "failed")).rejects.toThrow("摘要失败");
    expect(await service.get(session.id)).toEqual(saved);
    fail = false;cancel = true;await expect(send("取消", "cancelled")).rejects.toThrow();
    expect(await service.get(session.id)).toEqual(saved);
  } finally { database.onModuleDestroy();store.onModuleDestroy();await rm(root, { recursive: true, force: true }); }
});
