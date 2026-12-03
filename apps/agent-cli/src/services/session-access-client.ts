import { encodeServiceTenant, requireServiceTenant, resolveServiceEndpoint, SERVICE_TENANT_HEADER } from "@orbit/service-auth";
import type { OrganizationSessionExecution } from "@orbit/runtime-contracts";

/** 固定可序列化错误，不暴露隐藏会话、内部 URL 或响应正文。 */
export class OrganizationChatError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message = "组织会话操作失败。") { super(message); }
}

/** Agent 每次访问最新会话可见性；控制面故障默认拒绝，不缓存授权。 */
export class SessionAccessClient {
  constructor(private readonly baseURL: string, private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {}
  async get(sessionId: string, purpose: "read" | "execute" = "read"): Promise<OrganizationSessionExecution> {
    let response: Response | undefined;
    try {
      response = await this.fetchImpl(resolveServiceEndpoint(`/internal/sessions/${encodeURIComponent(sessionId)}/access?purpose=${purpose}`, this.baseURL), {
        redirect: "error", signal: AbortSignal.timeout(5_000), headers: { Authorization: `Bearer ${this.token}`,
          [SERVICE_TENANT_HEADER]: encodeServiceTenant(requireServiceTenant()) } });
      if (!response.ok) throw new OrganizationChatError(response.status === 404 ? 404 : 503, response.status === 404 ? "SESSION_NOT_FOUND" : "SESSION_CONTROL_UNAVAILABLE");
      if (!response.body) throw new Error();
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
      try { while (true) { const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.length; if (size > 32_768) throw new Error(); chunks.push(chunk.value); } }
      finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
      const session = JSON.parse(Buffer.concat(chunks).toString("utf8")).data as OrganizationSessionExecution;
      if (session.id !== sessionId || !Array.isArray(session.instructions) || !/^org-connection:[a-f0-9-]{36}$/.test(session.modelReference)
        || !["private", "organization"].includes(session.visibility) || !session.createdBy) throw new Error();
      return session;
    } catch (error) { if (error instanceof OrganizationChatError) throw error; throw new OrganizationChatError(503, "SESSION_CONTROL_UNAVAILABLE"); }
    finally { await response?.body?.cancel().catch(() => undefined); }
  }
}
