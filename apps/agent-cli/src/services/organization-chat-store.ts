import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { requireServiceTenant } from "@orbit/service-auth";
import type { OrganizationChatRun, OrganizationChatEvent, OrganizationSessionExecution } from "@orbit/runtime-contracts";
import { JsonFileRepository } from "../mastra/storage/json-file-repository.js";
import { OrganizationChatError } from "./session-access-client.js";

/** 输入和最终文本用于进程崩溃后的确定性提交，不包含供应商凭据。 */
export type StoredChatRun = OrganizationChatRun & {
  commandHash: string; keyHash: string; message?: string; keepRecent?: number;
  events: OrganizationChatEvent[]; sourceThreadId: string; targetThreadId?: string; retainedMessageIds?: string[];
};
export type StoredChatSession = { descriptor: OrganizationSessionExecution; threadId: string; tenantKey?: string; runs: StoredChatRun[] };
type ChatEnvelope = { sessions: Record<string, StoredChatSession>; purged?: Record<string, true> };
const terminal = (run: OrganizationChatRun) => ["succeeded", "failed", "cancelled"].includes(run.status);
export const chatHash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** 单 Agent 独占目录的持久化准入与幂等账本；所有变更经过串行原子替换。 */
export class OrganizationChatStore {
  private readonly repository: JsonFileRepository<ChatEnvelope>;
  constructor(options: { root?: string; persistenceEnabled?: boolean } = {}) {
    this.repository = new JsonFileRepository(join(options.root ?? process.cwd(), ".runtime", "organization-chat.json"), () => ({ sessions: {} }), options.persistenceEnabled ?? true);
  }
  key(id: string) { const identity = requireServiceTenant(); return chatHash([identity.issuer, identity.tenantId, id]); }
  async get(id: string) { return (await this.repository.read()).sessions[this.key(id)]; }
  async tombstone(id: string) { const key = this.key(id); await this.repository.update((value) => { (value.purged ??= {})[key] = true; }); }
  async claim(session: OrganizationSessionExecution, command: { idempotencyKey: string; message?: string; keepRecent?: number }) {
    const key = this.key(session.id); const identity = requireServiceTenant();
    let result!: { run: StoredChatRun; fresh: boolean };
    await this.repository.update((value) => {
      if (value.purged?.[key]) throw new OrganizationChatError(404, "SESSION_NOT_FOUND");
      const tenantKey = chatHash([identity.issuer, identity.tenantId]);
      const state = value.sessions[key] ??= { descriptor: session, threadId: randomUUID(), tenantKey, runs: [] };
      const keyHash = chatHash([identity.subject, command.idempotencyKey]); const commandHash = chatHash([command.message ?? null, command.keepRecent ?? null]);
      const existing = state.runs.find((run) => run.keyHash === keyHash);
      if (existing) {
        if (existing.commandHash !== commandHash) throw new OrganizationChatError(409, "SESSION_IDEMPOTENCY_CONFLICT", "幂等键已用于不同的会话请求。");
        result = { run: structuredClone(existing), fresh: false }; return;
      }
      if (state.runs.some((run) => !terminal(run))) throw new OrganizationChatError(409, "SESSION_BUSY", "同一会话已有正在处理的请求。");
      if (state.runs.length >= 200) throw new OrganizationChatError(429, "SESSION_HISTORY_LIMIT", "会话请求数量已达上限，请新建会话。");
      // 每个活动运行预留 192 KiB，保证终态、事件与提交结果不因接近容量上限而无法落盘。
      const reserve = 196_608; const bytes = (entry: unknown) => Buffer.byteLength(JSON.stringify(entry));
      const pendingReserve = (entry: StoredChatSession) => entry.runs.filter((run) => !terminal(run)).length * reserve;
      const states = Object.values(value.sessions);
      if (bytes(state) + reserve > 2_097_152
        || states.filter((entry) => entry.tenantKey === tenantKey).reduce((sum, entry) => sum + bytes(entry) + pendingReserve(entry), 0) + reserve > 16_777_216
        || states.reduce((sum, entry) => sum + bytes(entry) + pendingReserve(entry), 0) + reserve > 67_108_864) {
        throw new OrganizationChatError(429, "SESSION_STORAGE_LIMIT", "聊天持久化容量已满，请清理旧会话。");
      }
      const allRuns = Object.values(value.sessions).flatMap((state) => state.runs).filter((run) => !terminal(run));
      if (allRuns.length >= 10) throw new OrganizationChatError(429, "SESSION_CONCURRENCY_LIMIT", "聊天运行容量已满。");
      const run: StoredChatRun = { id: randomUUID(), sessionId: session.id, createdBy: identity.subject, kind: command.message === undefined ? "compact" : "message",
        status: "running", createdAt: Math.max(Date.now(), (state.runs.at(-1)?.createdAt ?? 0) + 2), commandHash, keyHash, message: command.message, keepRecent: command.keepRecent,
        sourceThreadId: state.threadId, events: [{ id: 1, type: "run.status", data: { status: "running" } }] };
      state.descriptor = session; state.runs.push(run); result = { run: structuredClone(run), fresh: true };
    });
    return result;
  }
  async update(sessionId: string, runId: string, mutate: (run: StoredChatRun, state: StoredChatSession) => void) {
    const key = this.key(sessionId);
    await this.repository.update((value) => {
      const state = value.sessions[key]; const run = state?.runs.find((run) => run.id === runId);
      if (!state || !run) throw new OrganizationChatError(404, "SESSION_RUN_NOT_FOUND");
      mutate(run, state);
    });
  }
  async remove(sessionId: string) { const key = this.key(sessionId); await this.repository.update((value) => { delete value.sessions[key]; }); }
}

/** 对外摘要排除幂等键、内部 Memory thread 和未提交输入。 */
export function publicChatRun(run: StoredChatRun): OrganizationChatRun {
  return { id: run.id, sessionId: run.sessionId, createdBy: run.createdBy, kind: run.kind, status: run.status,
    createdAt: run.createdAt, ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
    ...(run.status === "succeeded" && run.text !== undefined ? { text: run.kind === "compact" ? "上下文已压缩。" : run.text } : {}), ...(run.error ? { error: run.error } : {}) };
}
