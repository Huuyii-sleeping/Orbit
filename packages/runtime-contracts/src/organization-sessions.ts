/** 会话默认个人私有，只有创建者可显式共享给同组织获授权成员。 */
export type OrganizationSessionVisibility = "private" | "organization";

/** 创建请求只能绑定产品库中的固定 AgentVersion，不能提交执行身份或 Memory 标识。 */
export type CreateOrganizationSession = { title: string; agentProfileId: string; agentVersionId: string };

/** 产品层会话摘要；不暴露 Mastra 内部 thread/resource 或密钥。 */
export type OrganizationSession = CreateOrganizationSession & {
  id: string; createdBy: string; visibility: OrganizationSessionVisibility; revision: number;
  createdAt: number; updatedAt: number;
};

/** 可见会话分页；游标只表示排序位置，不作为资源授权凭据。 */
export type OrganizationSessionsPage = { sessions: OrganizationSession[]; nextCursor?: string };

/** 仅由已授权的内部控制面提供，Agent 不接受浏览器自报指令和模型配置。 */
export type OrganizationSessionExecution = OrganizationSession & { modelReference: string; instructions: string[] };

/** 发送与压缩统一使用持久化幂等键；重连查询同一 run，不再次触发推理。 */
export type OrganizationChatCommand = { idempotencyKey: string; message: string } | { idempotencyKey: string; keepRecent: number };

/** 独立聊天运行契约，消息与 Mastra 内部状态不混入执行身份。 */
export type OrganizationChatRun = {
  id: string; sessionId: string; createdBy: string; kind: "message" | "compact";
  status: "running" | "committing" | "succeeded" | "failed" | "cancelled";
  createdAt: number; finishedAt?: number; text?: string; error?: { code: string; message: string };
};

/** 有界可重放事件；SSE 游标只表示该运行的单调序号，不授予访问权。 */
export type OrganizationChatEvent = { id: number; type: "run.status" | "text.delta" | "run.final"; data: unknown };
