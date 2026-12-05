import { parseBuilderMemory, type AgentBuilderSession, type AgentBuilderTurnResult } from "@orbit/runtime-contracts";

/** 只转发尚未被摘要覆盖的消息正文；产品快照和审计 metadata 留在 BFF。 */
export function builderPendingHistory(session: AgentBuilderSession) {
  const memory = session.memory ? parseBuilderMemory(session.memory) : undefined;
  const covered = memory ? session.messages.findIndex(m => m.id === memory.coveredThroughMessageId && m.role === "assistant") : -1;
  if (memory && (covered < 0 || covered % 2 !== 1)) throw new Error("设计记忆覆盖范围失效，完整历史仍保留。");
  return session.messages.slice(covered + 1).map(({ id, role, content, at }) => ({ id, role, content, at }));
}

/** Runtime 候选只能覆盖本会话的完整前缀，近期消息必须是其完整连续后缀。 */
export function validateBuilderMemoryResult(session: AgentBuilderSession, result: AgentBuilderTurnResult) {
  const memory = result.memory ?? session.memory;
  const snapshot = result.contextSnapshot;
  if (!snapshot || snapshot.sessionRevision !== session.revision || snapshot.memoryRevision !== (memory?.revision ?? 0)) throw new Error("上下文记录缺失或修订不匹配，方案未保存。");
  const oldIndex = session.memory ? session.messages.findIndex(m => m.id === session.memory!.coveredThroughMessageId) : -1;
  const index = memory ? session.messages.findIndex(m => m.id === memory.coveredThroughMessageId) : -1;
  if (memory) {
    if (index < oldIndex || index < 0 || index % 2 !== 1 || session.messages[index]?.role !== "assistant" || memory.basedOnSessionRevision > session.revision) throw new Error("设计记忆不能覆盖未完成回合或回退历史。");
    const changed = JSON.stringify(memory) !== JSON.stringify(session.memory);
    if (changed && (index <= oldIndex || memory.basedOnSessionRevision !== session.revision || memory.revision !== (session.memory?.revision ?? 0) + snapshot.summaryCalls || snapshot.summaryCalls < 1)) throw new Error("设计记忆来源或版本无效。");
    if (!changed && snapshot.summaryCalls !== 0) throw new Error("设计记忆归纳记录无效。");
    for (const [key, role] of [["confirmedConstraints", "user"], ["openQuestions", "assistant"]] as const) {
      for (const fact of memory[key]) {
        const sourceIndex = session.messages.findIndex(m => m.id === fact.sourceMessageId);
        const source = session.messages[sourceIndex];
        if (sourceIndex < 0 || sourceIndex > index || source?.role !== role || !source.content.includes(fact.text)) throw new Error("设计记忆要点缺少本会话原文依据。");
      }
    }
  } else if (snapshot.summaryCalls !== 0) throw new Error("设计记忆归纳记录缺失。");
  const expectedIds = session.messages.slice(index + 1).map(m => m.id);
  if (snapshot.coveredThroughMessageId !== memory?.coveredThroughMessageId || JSON.stringify(snapshot.includedMessageIds) !== JSON.stringify(expectedIds) || expectedIds.length % 2 !== 0) throw new Error("上下文存在未归纳的历史缺口，方案未保存。");
  return { ...(memory ? { memory } : {}), contextSnapshot: snapshot };
}
