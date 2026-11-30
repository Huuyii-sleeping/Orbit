import type { WorkflowJsonSchema } from "./json-schema.js";

/** Human Approval interrupt 接受的业务动作。 */
export type ApprovalDecisionAction = "approve" | "reject";

/** 已计算并脱敏的审批展示字段。 */
export type ApprovalDisplayValue = {
  id: string;
  label: string;
  value: unknown;
};

/** 审批决定的结构化数据契约，来源于已发布 WorkflowVersion。 */
export type ApprovalDecisionSchema = WorkflowJsonSchema;

/** 判断未知值是否为审批决定动作。 */
export function isApprovalDecisionAction(value: unknown): value is ApprovalDecisionAction {
  return value === "approve" || value === "reject";
}

/** 本地单用户工作台的人工决定策略；不承诺组织角色或多人审批权限。 */
export const LOCAL_MANUAL_APPROVAL_POLICY_ID = "local-manual";
