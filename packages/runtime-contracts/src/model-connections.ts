/** 工作台保存的模型连接输入；apiKey 只在写入请求中传输。 */
export type ModelConnectionInput = {
  name: string;
  provider: string;
  modelId: string;
  baseUrl?: string;
  apiKey?: string;
};

/** 当前运行框架提供的接入选项；仅含公开元数据，不包含凭据或 SDK 类型。 */
export type ModelProviderSummary = {
  id: string;
  name: string;
  defaultBaseUrl?: string;
  /** 地址含账户占位符或使用通用兼容接口时，需要显式提供完整地址。 */
  requiresBaseUrl: boolean;
  /** 注册表中存在，但当前 Runtime 未装配对应 Gateway 的选项。 */
  unavailableReason?: string;
};

/** 模型连接的公开摘要，绝不返回凭据。reference 用于 Agent 配置和版本快照。 */
export type ModelConnectionSummary = Omit<ModelConnectionInput, "apiKey"> & {
  id: string;
  reference: string;
  hasApiKey: boolean;
  createdAt: number;
  /** 删除仅隐藏可选配置，保留已有引用与恢复能力。 */
  deletedAt?: number;
  /** 旧修订仍可运行；编辑草稿可据此提示升级。 */
  previousReferences?: string[];
};

/** 模型选择目录，同时保留部署中已配置的模型别名。 */
export type ModelConnectionCatalog = {
  connections: ModelConnectionSummary[];
  deletedConnections?: ModelConnectionSummary[];
  configuredModels: string[];
  defaultModel: string;
};

/** 编辑时提交当前引用以检测冲突；空密钥保留原值，清除需显式指定。 */
export type ModelConnectionUpdate = ModelConnectionInput & {
  reference: string;
  clearApiKey?: boolean;
};

/** 删除或恢复必须携带最新修订引用，避免操作过期页面。 */
export type ModelConnectionLifecycleInput = { reference: string };

/** 组织连接仅引用 OpenBao KV v2 的固定版本，名称不能包含路径。 */
export type OrganizationModelCredential = { name: string; version: number };

/** SaaS 连接配置不接收 apiKey；密钥由 OpenBao 原生管理入口维护。 */
export type OrganizationModelConnectionInput = {
  name: string;
  provider: "openai-compatible" | "openai" | "anthropic" | "google" | "deepseek";
  modelId: string;
  baseUrl?: string;
  credential: OrganizationModelCredential;
};

/** 不可变的组织模型配置修订；不包含密钥、Vault Token 或服务器路径。 */
export type OrganizationModelConnectionRevision = OrganizationModelConnectionInput & {
  id: string;
  reference: string;
  revision: number;
  createdAt: number;
};

/** 当前目录状态与固定修订分开，删除/恢复也递增 revision 以阻止陈旧页面写入。 */
export type OrganizationModelConnection = OrganizationModelConnectionRevision & { deletedAt?: number };

/** 目录分页游标仅表示最后一个连接 ID，不能授予任何组织权限。 */
export type OrganizationModelConnectionsPage = { connections: OrganizationModelConnection[]; nextCursor?: string };

/** 首批单 BFF/Agent 部署的模型保护策略；与供应商收费金额、订阅账单分开。 */
export const ORGANIZATION_MODEL_LIMITS = Object.freeze({
  tenantConcurrency: 2, globalConcurrency: 10, callsPerMinute: 20, callsPerDay: 100,
  dailyTokens: 1_000_000, reservedTokens: 9_216, maxOutputTokens: 1_024,
  promptBytes: 6_000, timeoutMs: 60_000, leaseMs: 70_000, responseBytes: 1_048_576,
});

/** 内部服务准入回执只携带配置和预算，不包含密钥正文。 */
export type OrganizationModelInvocation = { id: string; expiresAt: number; connection: OrganizationModelConnectionRevision };
/** 用量缺失或不可信时省略两个 token 字段；预算按预留量保守结算。 */
export type OrganizationModelCompletion = {
  outcome: "succeeded" | "failed" | "cancelled";
  inputTokens?: number; outputTokens?: number; errorCode?: string;
};
/** 当前组织 UTC 当日聚合；未知用量单独计数，chargedTokens 包含保守预留。 */
export type OrganizationModelUsage = {
  day: string; calls: number; active: number; known: number; unknown: number;
  inputTokens: number; outputTokens: number; chargedTokens: number;
};
