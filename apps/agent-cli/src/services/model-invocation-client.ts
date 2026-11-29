import { encodeServiceTenant, requireServiceTenant, resolveServiceEndpoint, SERVICE_TENANT_HEADER } from "@orbit/service-auth";
import type { OrganizationModelCompletion, OrganizationModelInvocation } from "@orbit/runtime-contracts";
import { ModelExecutionError } from "./model-execution-error.js";

/** 内部服务地址与 Token 来自部署配置；请求不会跟随重定向或缓存授权结果。 */
export class ModelInvocationClient {
  constructor(private readonly baseURL: string, private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {
    resolveServiceEndpoint("/internal/models/invocations", baseURL);
  }
  async begin(input: { reference: string; runId: string; nodeId: string }, signal: AbortSignal) {
    const data = await this.send("/invocations", input, signal) as OrganizationModelInvocation;
    if (!data || typeof data.id !== "string" || !Number.isSafeInteger(data.expiresAt) || data.connection?.reference !== input.reference || !data.connection.credential) throw new ModelExecutionError("MODEL_CONTROL_UNAVAILABLE");
    return data;
  }
  async complete(id: string, report: OrganizationModelCompletion): Promise<void> {
    // 调用取消后仍尝试有限时结算；失败保留数据库预留量，不执行补偿退款。
    await this.send(`/invocations/${encodeURIComponent(id)}/complete`, report, AbortSignal.timeout(5_000));
  }
  private async send(path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    let response: Response | undefined;
    try {
      response = await this.fetchImpl(resolveServiceEndpoint(`/internal/models${path}`, this.baseURL), { method: "POST", redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]), headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json",
          [SERVICE_TENANT_HEADER]: encodeServiceTenant(requireServiceTenant()) }, body: JSON.stringify(body) });
      if (!response.body) throw new Error();
      const reader = response.body.getReader(); let bytes = 0; const chunks: Uint8Array[] = [];
      try {
        while (true) { const chunk = await reader.read(); if (chunk.done) break; bytes += chunk.value.byteLength; if (bytes > 16_384) throw new Error(); chunks.push(chunk.value); }
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!response.ok || parsed.ok !== true) {
        const code = parsed?.error?.code;
        if (typeof code === "string" && /^MODEL_[A-Z_]{1,60}$/.test(code)) throw new ModelExecutionError(code);
        throw new Error();
      }
      return parsed.data;
    } catch (error) { if (error instanceof ModelExecutionError) throw error; throw new ModelExecutionError(signal.aborted ? "MODEL_CANCELLED" : "MODEL_CONTROL_UNAVAILABLE"); }
    finally { if (response?.body && !response.body.locked) await response.body.cancel().catch(() => undefined); }
  }
}
