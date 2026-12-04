import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { recordWorkflowHttp } from "./workflow-metrics.js";

const requestIdHeader = "x-request-id";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type Trace = { service: "bff" | "agent"; requestId: string; operation: string; runId?: string };
const traces = new AsyncLocalStorage<Trace>();

/** 从固定工作流路由生成技术日志，并在服务间保持同一请求 ID。 */
export function traceWorkflowRequests(service: Trace["service"], trustRequestId = false) {
  const prefix = service === "bff" ? "/api/workflow-runs" : "/workflow-runs";
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const path = (req.url ?? "").split("?", 1)[0];
    if (path !== prefix && !path.startsWith(`${prefix}/`)) { next(); return; }
    const suffix = path.slice(prefix.length);
    const route = /^\/[^/]+(?:\/(events|cancel|resume|definition))?\/?$/.exec(suffix);
    const collection = suffix === "" || suffix === "/";
    let operation = "unknown";
    if (collection) operation = req.method === "POST" ? "start" : "list";
    else if (route) operation = route[1] ?? "get";
    const forwarded = trustRequestId ? req.headersDistinct[requestIdHeader] : undefined;
    const requestId = forwarded?.length === 1 && uuid.test(forwarded[0]) ? forwarded[0] : randomUUID();
    const trace: Trace = { service, requestId, operation };
    const start = performance.now();

    res.setHeader(requestIdHeader, requestId);
    res.once("close", () => {
      const status = res.headersSent ? res.statusCode : undefined;
      const durationMs = performance.now() - start;
      recordWorkflowHttp(service, operation, status, res.writableFinished, durationMs);
      console.info(JSON.stringify({
        ...trace, event: "workflow.http", at: new Date().toISOString(),
        status,
        outcome: res.writableFinished ? "complete" : "disconnected",
        durationMs: Math.round(durationMs),
      }));
    });
    traces.run(trace, next);
  };
}

/** 只有已生成或已验证归属的运行 ID 才能进入日志。 */
export function associateWorkflowRun(runId: string): void {
  const trace = traces.getStore();
  if (trace && uuid.test(runId)) trace.runId = runId;
}

/** 从当前工作流请求取用于内部代理的追踪头。 */
export function workflowTraceHeaders(): Record<string, string> {
  const trace = traces.getStore();
  return trace ? { [requestIdHeader]: trace.requestId } : {};
}

/** 记录代理故障分类，避免把上游返回体、URL 或异常原文写入技术日志。 */
export function logWorkflowUpstreamFailure(status: number, failure: "response" | "timeout" | "connection" | "cancelled"): void {
  const trace = traces.getStore();
  if (trace) console.info(JSON.stringify({ ...trace, event: "workflow.upstream_failure", at: new Date().toISOString(), status, failure }));
}

/** 关联请求返回后异步持久化的运行结果。 */
export function logWorkflowRunResult(runId: string, status: string, reason?: "output_limit" | "execution_failed"): void {
  const trace = traces.getStore();
  if (trace && uuid.test(runId)) {
    console.info(JSON.stringify({ ...trace, runId, event: "workflow.result", at: new Date().toISOString(), status, reason }));
  }
}

/** 关联工作流的供应商调用，只记录系统 ID、状态、耗时与固定故障码。 */
export function logWorkflowModelInvocation(input: {
  runId: string;
  invocationId: string;
  outcome: "succeeded" | "failed" | "cancelled";
  errorCode?: string;
  upstreamStatus?: number;
  usageKnown: boolean;
  settlement: "recorded" | "failed";
  durationMs: number;
}): void {
  const trace = traces.getStore();
  if (trace?.service !== "agent" || !uuid.test(input.invocationId)) return;
  const executionRunId = uuid.test(input.runId) ? input.runId : undefined;
  const runId = trace.runId ?? executionRunId;
  if (!runId) return;
  console.info(JSON.stringify({
    event: "workflow.model_invocation", at: new Date().toISOString(), service: trace.service,
    requestId: trace.requestId, operation: trace.operation, runId,
    executionRunId: executionRunId !== runId ? executionRunId : undefined,
    invocationId: input.invocationId, outcome: input.outcome, errorCode: input.errorCode,
    upstreamStatus: input.upstreamStatus, usageKnown: input.usageKnown, settlement: input.settlement,
    durationMs: input.durationMs,
  }));
}
