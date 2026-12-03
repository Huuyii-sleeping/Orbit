import type { BrowserWorkflowRunSummary } from "@orbit/runtime-contracts";
import type { WorkflowRunActivityPosition } from "./workflow-run-pagination.js";
import type {
  WorkflowDraft,
  WorkflowRunMode,
  WorkflowNodeRunSnapshot,
  WorkflowRunSnapshot,
  WorkflowRuntimeEvent,
} from "@orbit/workflow-core";

/** Web 启动运行时使用的权威工作流引用。 */
export type StartWorkflowRunInput = {
  workflowId: string;
  mode: WorkflowRunMode;
  versionId?: string;
  draft?: WorkflowDraft;
  inputs?: Record<string, unknown>;
  targetNodeId?: string;
  nodeInputs?: Record<string, unknown>;
};

/** 绑定当前 waiting interrupt 的运行恢复命令。 */
export type ResumeWorkflowRunInput = {
  interruptId: string;
  action: "approve" | "reject";
  data?: Record<string, unknown>;
  idempotencyKey: string;
};

/** BFF 持久化的节点运行快照。 */
export type { WorkflowNodeRunSnapshot, WorkflowRunSnapshot };

/** Repository 只保存 Agent 产生的运行事实，不执行节点。 */
export interface WorkflowRunsRepository {
  saveRun(run: WorkflowRunSnapshot, initiatedBy?: string, definition?: WorkflowDraft): void;
  /** 由可信启动身份写入，历史未绑定记录返回 null，不能通过后续快照改写。 */
  getInitiator(runId: string): string | null;
  /** 读取启动时固定的展示定义；旧记录可能没有快照。 */
  getDefinition(runId: string): WorkflowDraft | null;
  /** 清除被 Agent 明确拒绝的启动预留。 */
  discardQueued(runId: string): void;
  /** 仅对待确认的启动记录写回活动快照。 */
  confirmQueued(run: WorkflowRunSnapshot): void;
  /** 由可信启动身份写入，历史未绑定记录返回 null，不能通过后续快照改写。 */
  getInitiator(runId: string): string | null;
  getRun(runId: string): WorkflowRunSnapshot | null;
  /** 读取指定工作流的近期运行投影。 */
  listByWorkflow(workflowId: string, limit?: number): WorkflowRunSnapshot[];
  /** 未完成运行优先的有界摘要，不让旧审批被新终态记录挤出。 */
  listActivity(workflowId: string, limit?: number): BrowserWorkflowRunSummary[];
  /** 从排序位置继续读取摘要，包含内部排序字段供服务端生成下一页游标。 */
  listActivityAfter(workflowId: string, limit: number, after?: WorkflowRunActivityPosition): (BrowserWorkflowRunSummary & { terminal: 0 | 1 })[];
  saveEvent(event: WorkflowRuntimeEvent): boolean;
  listEvents(runId: string, sinceId?: number): WorkflowRuntimeEvent[];
}

/** 运行投影持久化注入标识。 */
export const WORKFLOW_RUNS_REPOSITORY = Symbol("WORKFLOW_RUNS_REPOSITORY");
