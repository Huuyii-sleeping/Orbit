import { AgentProxyService } from "../runtime-connection/agent-proxy.service.js";
import { OrganizationSessionsService } from "./organization-sessions.service.js";
import { OrganizationSessionError } from "./organization-sessions.errors.js";
import { OrganizationOperationsService } from "../identity/organization-operations.service.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { writeStreamChunk } from "../stream-utils.js";
import { createHash } from "node:crypto";

/** 用户请求只提交消息和幂等键；Agent 每次通过受信回调取得真正的会话执行配置。 */
export class OrganizationChatProxyService {
  constructor(private readonly sessions: OrganizationSessionsService, private readonly agent: AgentProxyService,
    private readonly operations: OrganizationOperationsService) {}
  async request(sessionId: string, action: "history" | "messages" | "compact" | "run" | "cancel", body?: unknown, runId?: string) {
    this.sessions.get(sessionId);
    if (["messages", "compact", "cancel"].includes(action)) { this.operations.require("session.send"); this.operations.require("model.use"); }
    if (action === "messages" || action === "compact") this.sessions.assertSkillUse(sessionId);
    const path = `/organization-chat/${encodeURIComponent(sessionId)}/${action === "run" || action === "cancel" ? `runs/${encodeURIComponent(runId ?? "")}${action === "cancel" ? "/cancel" : ""}` : action}`;
    const execute = async () => {
      const result = await this.agent.proxyJson({ method: ["history", "run"].includes(action) ? "GET" : "POST", pathname: path, body });
      this.sessions.get(sessionId); // 异步窗口内共享被收回时不返回历史或模型文本。
      const data = result.body as { ok?: boolean; data?: unknown; error?: { code?: string } };
      if (!result.ok || result.status >= 400 || data.ok !== true) throw new OrganizationSessionError(result.status >= 400 ? result.status : 503,
        typeof data.error?.code === "string" && /^[A-Z_]{1,80}$/.test(data.error.code) ? data.error.code : "SESSION_RUNTIME_UNAVAILABLE", "会话执行服务不可用或请求被拒绝。");
      return data.data;
    };
    if (["history", "run"].includes(action)) return execute();
    const key = body && typeof body === "object" && "idempotencyKey" in body && typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined;
    return this.operations.perform("session.send", { type: "session", id: sessionId }, execute, {
      mutation: action === "messages" ? "session.message" : action === "compact" ? "session.compact" : "session.cancel",
      ...(key ? { idempotencyKeyHash: createHash("sha256").update(key).digest("hex") } : {}),
    });
  }
  async stream(sessionId: string, runId: string, req: IncomingMessage, res: ServerResponse) {
    this.sessions.get(sessionId);
    const cursor = req.headers["last-event-id"] ?? new URL(req.url ?? "/", "http://localhost").searchParams.get("cursor") ?? "0";
    if (typeof cursor !== "string" || !/^\d{1,8}$/.test(cursor)) throw new OrganizationSessionError(400, "SESSION_CURSOR_INVALID", "事件游标无效。");
    const controller = new AbortController(); const close = () => controller.abort(); res.once("close", close);
    const recheck = setInterval(() => { try { this.sessions.get(sessionId); } catch { controller.abort(); res.destroy(); } }, 250); recheck.unref();
    try {
      const upstream = await this.agent.organizationChatStream(sessionId, runId, cursor, controller.signal);
      this.sessions.get(sessionId);
      if (!upstream.ok || !upstream.body) { await upstream.body?.cancel(); throw new OrganizationSessionError(upstream.status, "SESSION_STREAM_UNAVAILABLE", "会话事件不可用。"); }
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" }); res.flushHeaders();
      const reader = upstream.body.getReader();
      try {
        while (true) { const chunk = await reader.read(); if (chunk.done) break; this.sessions.get(sessionId); if (!await writeStreamChunk(res, chunk.value)) break; }
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
      res.end();
    } catch (error) { if (!controller.signal.aborted && !res.headersSent) throw error; res.destroy(); }
    finally { clearInterval(recheck); res.off("close", close); controller.abort(); }
  }
}
