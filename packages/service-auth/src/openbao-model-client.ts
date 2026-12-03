import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { requireServiceTenant, type ServiceTenantIdentity } from "./tenant-context.js";

/** 仅由部署配置提供，Token 文件应由 OpenBao Agent 等成熟认证组件维护。 */
export type OpenBaoModelOptions = { baseURL: string; mount: string; tokenFile: string };
/** 精确 KV v2 版本，禁止 latest 和客户端指定的任意路径。 */
export type OpenBaoModelReference = { name: string; version: number };

/** 不携带 URL、Token、响应正文或底层 cause，防止异常序列化泄漏凭据。 */
export class OpenBaoModelError extends Error {
  readonly statusCode = 503;
  constructor(readonly code: "MODEL_CREDENTIAL_UNAVAILABLE" | "MODEL_CREDENTIAL_CANCELLED" = "MODEL_CREDENTIAL_UNAVAILABLE") {
    super(code === "MODEL_CREDENTIAL_CANCELLED" ? "组织模型凭据读取已取消。" : "组织模型凭据不可用。");
  }
}

/** 路径来自可信组织，subject 不参与共享组织凭据命名；ACL 仍需独立限制权限。 */
export function organizationModelSecretPrefix(identity: Pick<ServiceTenantIdentity, "issuer" | "tenantId">) {
  return `organizations/${createHash("sha256").update(JSON.stringify([identity.issuer, identity.tenantId])).digest("hex")}/models`;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new OpenBaoModelError();
  return value as Record<string, unknown>;
}
function active(value: unknown) {
  const metadata = object(value);
  if (metadata.destroyed !== false || metadata.deletion_time !== "") throw new OpenBaoModelError();
  return metadata;
}

/** OpenBao 原生 HTTP API 的有界适配；BFF/执行端分别实例化并使用不同 ACL 的 Token。 */
export class OpenBaoModelClient {
  private readonly baseURL: string;
  constructor(private readonly options: OpenBaoModelOptions, private readonly fetchImpl: typeof fetch = fetch, env = process.env) {
    try {
      const url = new URL(options.baseURL);
      const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
      if ((url.protocol !== "https:" && !(env.NODE_ENV !== "production" && loopback && url.protocol === "http:"))
        || url.username || url.password || url.search || url.hash || url.pathname !== "/"
        || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(options.mount) || !options.tokenFile) throw new Error();
      this.baseURL = url.origin;
    } catch { throw new Error("OpenBao model credentials configuration is invalid"); }
  }

  /** 控制面只读 metadata，不需要 data 权限。 */
  async verify(reference: OpenBaoModelReference, signal?: AbortSignal): Promise<void> {
    const body = await this.request("metadata", reference, signal);
    if (signal?.aborted) throw new OpenBaoModelError("MODEL_CREDENTIAL_CANCELLED");
    const versions = object(object(body.data).versions);
    if (!Object.hasOwn(versions, String(reference.version))) throw new OpenBaoModelError();
    active(versions[String(reference.version)]);
  }

  /** 执行端每次读取固定版本，无内存/磁盘密钥缓存，不回退到部署 API Key。 */
  async readApiKey(reference: OpenBaoModelReference, signal?: AbortSignal): Promise<string> {
    const body = await this.request("data", reference, signal);
    if (signal?.aborted) throw new OpenBaoModelError("MODEL_CREDENTIAL_CANCELLED");
    const data = object(body.data); const metadata = active(data.metadata);
    if (metadata.version !== reference.version) throw new OpenBaoModelError();
    const apiKey = object(data.data).apiKey;
    if (typeof apiKey !== "string" || !apiKey.trim() || apiKey.length > 8192 || /[\u0000-\u001f\u007f]/.test(apiKey)) throw new OpenBaoModelError();
    return apiKey;
  }

  private async request(kind: "metadata" | "data", reference: OpenBaoModelReference, signal?: AbortSignal) {
    let response: Response | undefined;
    try {
      if (signal?.aborted) throw new OpenBaoModelError("MODEL_CREDENTIAL_CANCELLED");
      const identity = requireServiceTenant();
      if (!reference || typeof reference.name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(reference.name)
        || !Number.isSafeInteger(reference.version) || reference.version < 1) throw new OpenBaoModelError();
      const path = `${organizationModelSecretPrefix(identity)}/${reference.name}`;
      const token = await this.readToken();
      if (signal?.aborted) throw new OpenBaoModelError("MODEL_CREDENTIAL_CANCELLED");
      const deadline = AbortSignal.timeout(5_000);
      const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
      response = await this.fetchImpl(`${this.baseURL}/v1/${this.options.mount}/${kind}/${path}${kind === "data" ? `?version=${reference.version}` : ""}`, {
        headers: { "X-Vault-Token": token, Accept: "application/json" }, redirect: "error", signal: combined,
      });
      if (!response.ok || !response.body) throw new OpenBaoModelError();
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
      try {
        while (true) {
          const chunk = await reader.read(); if (chunk.done) break;
          bytes += chunk.value.byteLength; if (bytes > 65_536) throw new OpenBaoModelError(); chunks.push(chunk.value);
        }
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
      if (combined.aborted) throw new OpenBaoModelError();
      return object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    } catch { throw new OpenBaoModelError(signal?.aborted ? "MODEL_CREDENTIAL_CANCELLED" : "MODEL_CREDENTIAL_UNAVAILABLE"); }
    finally { if (response?.body && !response.body.locked) await response.body.cancel().catch(() => undefined); }
  }

  private async readToken() {
    // O_NONBLOCK 使误配置的 FIFO 不会在 fstat 前挂起；大小检查后仍有界读取以防文件增长。
    const file = await open(this.options.tokenFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size < 1 || stat.size > 8192) throw new OpenBaoModelError();
      const bytes = Buffer.alloc(8193); let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null);
        if (!bytesRead) break; offset += bytesRead;
      }
      if (offset > 8192) throw new OpenBaoModelError();
      const token = bytes.subarray(0, offset).toString("utf8").trim();
      if (!token || /\s|[\u0000-\u001f\u007f]/.test(token)) throw new OpenBaoModelError();
      return token;
    } finally { await file.close(); }
  }
}
