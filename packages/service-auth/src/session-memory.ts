import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { currentServiceTenant, requireServiceTenant, serviceTenantOwner, type ServiceTenantIdentity } from "./tenant-context.js";

/** 仅能由服务端查到的会话描述建立，禁止从浏览器字段/header 直接构造。 */
export type SessionMemoryDescriptor = { id: string; createdBy: string; visibility: "private" | "organization" };
type Ownership = { ownerId: string; resourceId: string };
const context = new AsyncLocalStorage<{ identity: Readonly<ServiceTenantIdentity>; sessionId: string }>();
/** 固定错误不泄漏隐藏会话的创建者或内部 Memory 标识。 */
export class SessionMemoryScopeError extends Error {
  readonly code = "SESSION_MEMORY_SCOPE_REQUIRED"; readonly statusCode = 403;
  constructor() { super("Authorized session memory context is required"); }
}
function hash(value: unknown) { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }

/** 同一组织共享会话保持稳定 resource；私有/共享访问另由会话授权校验，不能只依赖哈希。 */
export function sessionMemoryBinding(identity: ServiceTenantIdentity, sessionId: string): Ownership {
  return { ownerId: serviceTenantOwner(identity), resourceId: `session-memory:${hash([identity.issuer, identity.tenantId, sessionId])}` };
}

/** 调用前必须完成持久化会话的最新归属、可见性和角色授权；此处再次核验私有创建者。 */
export function runWithSessionMemory<T>(session: SessionMemoryDescriptor, operation: () => T): T {
  const identity = requireServiceTenant();
  if (!session || typeof session.id !== "string" || !session.id || session.id.length > 256
    || !session.createdBy || !["private", "organization"].includes(session.visibility)
    || session.visibility === "private" && session.createdBy !== identity.subject) throw new SessionMemoryScopeError();
  return context.run(Object.freeze({ identity, sessionId: session.id }), operation);
}

/** 已获准的一个会话范围不能被切换租户/subject 或自报 owner/resource 扩大。 */
export function assertSessionMemoryOwnership(input: Ownership): void {
  const identity = currentServiceTenant();
  if (!identity) return;
  const scope = context.getStore();
  if (!scope || scope.identity.issuer !== identity.issuer || scope.identity.tenantId !== identity.tenantId || scope.identity.subject !== identity.subject) throw new SessionMemoryScopeError();
  const expected = sessionMemoryBinding(identity, scope.sessionId);
  if (input.ownerId !== expected.ownerId || input.resourceId !== expected.resourceId) throw new SessionMemoryScopeError();
}

/** 逻辑 thread/message ID 不直接成为 Mastra 全局主键；本地历史 ID 保持兼容。 */
export function sessionMemoryStorageId(kind: "mapping" | "thread" | "message", id: string, ownership: Ownership, threadId?: string): string {
  assertSessionMemoryOwnership(ownership);
  const identity = currentServiceTenant();
  if (!identity) return id;
  if (typeof id !== "string" || !id || id.length > 256) throw new SessionMemoryScopeError();
  return `session-${kind}:${hash([identity.issuer, identity.tenantId, context.getStore()!.sessionId, kind, threadId ?? null, id])}`;
}
