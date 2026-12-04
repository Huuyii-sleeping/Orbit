import type { IncomingMessage, ServerResponse } from "node:http";
import { matchesAgentServiceToken, resolveAgentServiceToken } from "./agent-service-auth.js";

const buckets = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 15, 60];
const descriptions = {
  orbit_workflow_http_requests_total: "Workflow HTTP requests by operation and response class.",
  orbit_workflow_http_duration_seconds: "Completed non-streaming workflow HTTP request duration in seconds.",
  orbit_workflow_runs_total: "Workflow runs persisted in a terminal state.",
  orbit_workflow_startup_seconds: "Time from workflow run creation to execution start in seconds.",
  orbit_model_invocations_total: "Organization model calls by outcome, settlement and usage availability.",
  orbit_model_invocation_duration_seconds: "Organization model invocation duration in seconds.",
  orbit_model_tokens_total: "Provider-reported tokens from recorded organization model settlements.",
};
type MetricName = keyof typeof descriptions;
const families = new Map<MetricName, { type: "counter" | "histogram"; samples: Map<string, number> }>();

function add(name: MetricName, type: "counter" | "histogram", labels: string, value: number) {
  const family = families.get(name) ?? { type, samples: new Map<string, number>() };
  family.samples.set(labels, (family.samples.get(labels) ?? 0) + value);
  families.set(name, family);
}

function observe(name: MetricName, labels: string, seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return;
  // Store the individual histogram series under their common family.
  for (const boundary of [...buckets, "+Inf"] as const) {
    add(name, "histogram", `_bucket{${labels},le="${boundary}"}`, Number(boundary === "+Inf" || seconds <= boundary));
  }
  add(name, "histogram", `_sum{${labels}}`, seconds);
  add(name, "histogram", `_count{${labels}}`, 1);
}

/** 按固定路由分类，以响应完成或连接断开为采集点。 */
export function recordWorkflowHttp(service: "bff" | "agent", operation: string, status: number | undefined, finished: boolean, durationMs: number) {
  const outcome = status === undefined ? "disconnected" : `${Math.floor(status / 100)}xx`;
  const labels = `service="${service}",operation="${operation}",outcome="${outcome}"`;
  add("orbit_workflow_http_requests_total", "counter", `{${labels}}`, 1);
  if (operation !== "events" && finished) observe("orbit_workflow_http_duration_seconds", labels, durationMs / 1000);
}

/** 成功持久化后的运行终态和启动延迟。 */
export function recordWorkflowCompletion(status: string, startupMs?: number) {
  if (status !== "succeeded" && status !== "failed" && status !== "cancelled") return;
  const labels = `outcome="${status}"`;
  add("orbit_workflow_runs_total", "counter", `{${labels}}`, 1);
  if (startupMs !== undefined) observe("orbit_workflow_startup_seconds", labels, startupMs / 1000);
}

/** 记录组织模型调用和可信供应商用量。 */
export function recordOrganizationModelMetrics(
  outcome: "succeeded" | "failed" | "cancelled", settlement: "recorded" | "failed",
  durationMs: number, inputTokens?: number, outputTokens?: number,
) {
  const usage = inputTokens === undefined || outputTokens === undefined ? "unknown" : "known";
  const labels = `outcome="${outcome}",settlement="${settlement}",usage="${usage}"`;
  add("orbit_model_invocations_total", "counter", `{${labels}}`, 1);
  observe("orbit_model_invocation_duration_seconds", labels, durationMs / 1000);
  if (inputTokens !== undefined && outputTokens !== undefined && settlement === "recorded") {
    add("orbit_model_tokens_total", "counter", '{direction="input"}', inputTokens);
    add("orbit_model_tokens_total", "counter", '{direction="output"}', outputTokens);
  }
}

/** 指标按部署配置启用，只接受独立的采集凭据。 */
export function createWorkflowMetricsMiddleware(env = process.env) {
  const token = resolveAgentServiceToken({}, { AGENT_SERVICE_TOKEN: env.ORBIT_METRICS_TOKEN });
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!token || req.method !== "GET" || req.url !== "/internal/metrics") { next(); return; }
    res.setHeader("Cache-Control", "no-store");
    if (req.headersDistinct.authorization?.length !== 1 || !matchesAgentServiceToken(req.headers.authorization, token)) {
      res.writeHead(401).end();
      return;
    }
    const memory = process.memoryUsage();
    const cpu = process.cpuUsage();
    const values = [
      "# HELP orbit_process_resident_memory_bytes Process resident memory in bytes.",
      "# TYPE orbit_process_resident_memory_bytes gauge",
      `orbit_process_resident_memory_bytes ${memory.rss}`,
      "# HELP orbit_process_cpu_seconds_total Process CPU time in seconds.",
      "# TYPE orbit_process_cpu_seconds_total counter",
      `orbit_process_cpu_seconds_total ${(cpu.user + cpu.system) / 1_000_000}`,
    ];
    for (const [name, family] of families) {
      values.push(`# HELP ${name} ${descriptions[name]}`);
      values.push(`# TYPE ${name} ${family.type}`);
      for (const [suffix, value] of family.samples) values.push(`${name}${suffix} ${value}`);
    }
    res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" }).end(`${values.join("\n")}\n`);
  };
}
