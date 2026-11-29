import type { OrganizationModelConnectionInput } from "@orbit/runtime-contracts";

/** 控制面领域错误只使用固定文案，不回显凭据或请求正文。 */
export class OrganizationModelConnectionError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}

const invalid = () => new OrganizationModelConnectionError(400, "MODEL_CONNECTION_INVALID", "模型连接字段或修订无效。");
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw invalid();
  return value.trim();
}

/** 仅接受配置和受控名称/固定版本引用，不接受 apiKey、Vault 路径或 Token。 */
export function parseOrganizationModelInput(value: unknown): OrganizationModelConnectionInput {
  const data = object(value);
  if (Object.keys(data).some((key) => !["name", "provider", "modelId", "baseUrl", "credential"].includes(key))) throw invalid();
  const provider = data.provider;
  if (provider !== "openai-compatible" && provider !== "openai" && provider !== "anthropic" && provider !== "google" && provider !== "deepseek") throw invalid();
  const credential = object(data.credential);
  if (Object.keys(credential).some((key) => key !== "name" && key !== "version")) throw invalid();
  const name = text(credential.name, 80);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name) || !Number.isSafeInteger(credential.version) || Number(credential.version) < 1) throw invalid();
  let baseUrl: string | undefined;
  if (data.baseUrl !== undefined) {
    try {
      const url = new URL(text(data.baseUrl, 2048));
      // 控制面仅保存语法有效的 HTTPS 地址；执行前仍必须独立完成 DNS/出口 SSRF 保护。
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw invalid();
      baseUrl = url.href.replace(/\/$/, "");
    } catch { throw invalid(); }
  }
  if (provider === "openai-compatible" && !baseUrl) throw invalid();
  return { name: text(data.name, 80), provider, modelId: text(data.modelId, 160), ...(baseUrl ? { baseUrl } : {}), credential: { name, version: Number(credential.version) } };
}

/** 生命周期与编辑请求必须使用最新目录 revision，包括删除和恢复产生的变化。 */
export function parseModelRevision(value: unknown) {
  const data = object(value);
  const revision = data.expectedRevision;
  if (!Number.isSafeInteger(revision) || Number(revision) < 1) throw invalid();
  return { expectedRevision: Number(revision), fields: Object.fromEntries(Object.entries(data).filter(([key]) => key !== "expectedRevision")) };
}

/** 固定分页大小，不允许无限列举或将游标解释为路径/租户参数。 */
export function parseModelPage(value: { limit?: number; cursor?: string; deleted?: boolean } = {}) {
  const limit = value.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (value.cursor !== undefined && (typeof value.cursor !== "string" || !/^[a-f0-9-]{36}$/.test(value.cursor)))
    || (value.deleted !== undefined && typeof value.deleted !== "boolean")) throw invalid();
  return { limit, cursor: value.cursor ?? "", deleted: value.deleted ?? false };
}
