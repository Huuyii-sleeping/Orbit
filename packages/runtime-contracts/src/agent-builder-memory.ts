/** 有原文依据的历史设计要点，不授予权限，不替代当前方案。 */
export type BuilderMemoryFact = { text: string; sourceMessageId: string };
/** 仅覆盖已完成回合的设计记忆；完整原始历史仍由 BFF 保存。 */
export type BuilderDesignMemory = {
  revision: number;
  basedOnSessionRevision: number;
  coveredThroughMessageId: string;
  summary: string;
  confirmedConstraints: BuilderMemoryFact[];
  openQuestions: BuilderMemoryFact[];
};
/** 一轮实际上下文的选择记录，不复制原始消息正文。 */
export type BuilderContextSnapshot = {
  sessionRevision: number;
  memoryRevision: number;
  includedMessageIds: string[];
  coveredThroughMessageId?: string;
  estimatedInputTokens: number;
  inputBudgetTokens: number;
  contextWindowTokens: number;
  outputReserveTokens: number;
  toolReserveTokens: number;
  estimator: "tokenx-1.3-margin-20pct";
  summaryCalls: number;
};

/** 严格解析记忆摘要，保留来源；来源是否属于本会话由持久化边界再检查。 */
export function parseBuilderMemory(value: unknown): BuilderDesignMemory {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("设计记忆格式无效。");
  const data = value as Record<string, unknown>;
  const keys = ["revision", "basedOnSessionRevision", "coveredThroughMessageId", "summary", "confirmedConstraints", "openQuestions"];
  if (Object.keys(data).some(key => !keys.includes(key)) || !Number.isSafeInteger(data.revision) || Number(data.revision) < 1 || !Number.isSafeInteger(data.basedOnSessionRevision) || Number(data.basedOnSessionRevision) < 0 || typeof data.coveredThroughMessageId !== "string" || !data.coveredThroughMessageId || data.coveredThroughMessageId.length > 200 || typeof data.summary !== "string" || !data.summary.trim() || data.summary.length > 2200) throw new Error("设计记忆格式无效。");
  const facts = (items: unknown): BuilderMemoryFact[] => {
    if (!Array.isArray(items) || items.length > 8) throw new Error("设计记忆要点过多。");
    return items.map(item => {
      if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some(key => !["text", "sourceMessageId"].includes(key)) || typeof item.text !== "string" || !item.text.trim() || item.text.length > 180 || typeof item.sourceMessageId !== "string" || !item.sourceMessageId || item.sourceMessageId.length > 200) throw new Error("设计记忆来源无效。");
      return { text: item.text, sourceMessageId: item.sourceMessageId };
    });
  };
  return { revision: Number(data.revision), basedOnSessionRevision: Number(data.basedOnSessionRevision), coveredThroughMessageId: data.coveredThroughMessageId, summary: data.summary.trim(), confirmedConstraints: facts(data.confirmedConstraints), openQuestions: facts(data.openQuestions) };
}

/** 校验 Runtime 返回的预算记录，拒绝负预算或未知估算策略。 */
export function parseBuilderContextSnapshot(value: unknown): BuilderContextSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("上下文记录无效。");
  const d = value as Record<string, unknown>;
  for (const key of ["sessionRevision", "memoryRevision", "estimatedInputTokens", "inputBudgetTokens", "contextWindowTokens", "outputReserveTokens", "toolReserveTokens", "summaryCalls"]) {
    if (!Number.isSafeInteger(d[key]) || Number(d[key]) < 0) throw new Error("上下文预算记录无效。");
  }
  if (!Array.isArray(d.includedMessageIds) || d.includedMessageIds.length > 64 || d.includedMessageIds.some(id => typeof id !== "string" || !id || id.length > 200) || new Set(d.includedMessageIds).size !== d.includedMessageIds.length || d.estimator !== "tokenx-1.3-margin-20pct" || Number(d.estimatedInputTokens) > Number(d.inputBudgetTokens) || Number(d.inputBudgetTokens) + Number(d.outputReserveTokens) + Number(d.toolReserveTokens) > Number(d.contextWindowTokens) || Number(d.contextWindowTokens) > 128000 || Number(d.summaryCalls) > 64 || (d.coveredThroughMessageId !== undefined && (typeof d.coveredThroughMessageId !== "string" || !d.coveredThroughMessageId))) throw new Error("上下文预算记录无效。");
  return { sessionRevision: Number(d.sessionRevision), memoryRevision: Number(d.memoryRevision), includedMessageIds: [...d.includedMessageIds], ...(typeof d.coveredThroughMessageId === "string" ? { coveredThroughMessageId: d.coveredThroughMessageId } : {}), estimatedInputTokens: Number(d.estimatedInputTokens), inputBudgetTokens: Number(d.inputBudgetTokens), contextWindowTokens: Number(d.contextWindowTokens), outputReserveTokens: Number(d.outputReserveTokens), toolReserveTokens: Number(d.toolReserveTokens), estimator: d.estimator, summaryCalls: Number(d.summaryCalls) };
}
