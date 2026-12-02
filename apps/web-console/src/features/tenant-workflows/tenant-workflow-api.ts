import type { BrowserWorkflowRun, BrowserWorkflowRunPage } from "@orbit/runtime-contracts";
import { requestJson, type OrganizationRequestScope } from "../../api/client";

/** 读取当前组织工作流的一页运行索引。 */
export async function fetchOrganizationRuns(workflowId: string, scope: OrganizationRequestScope, options: { cursor?: string; signal?: AbortSignal } = {}) {
  const query = new URLSearchParams({ workflowId, limit: "10" });
  if (options.cursor) query.set("cursor", options.cursor);
  const response = await requestJson<{ data: BrowserWorkflowRunPage }>(`/api/workflow-runs?${query}`, { signal: options.signal }, scope);
  return response.data;
}

/** 读取真实状态及可信发起人，用于展示自审批限制。 */
export async function fetchOrganizationRun(runId: string, scope: OrganizationRequestScope, signal?: AbortSignal) {
  const response = await requestJson<{ data: BrowserWorkflowRun }>(`/api/workflow-runs/${encodeURIComponent(runId)}`, { signal }, scope);
  return response.data;
}
