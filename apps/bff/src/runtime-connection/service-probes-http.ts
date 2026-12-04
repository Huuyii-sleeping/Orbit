import type { Express } from "express";
import { markSaasResponse, writeJson } from "../http/http-utils.js";
import type { AgentProxyService } from "./agent-proxy.service.js";

/** 在身份中间件前提供无会话探针，响应只包含固定状态字段。 */
export function mountServiceProbes(app: Express, options: {
  agentProxy: AgentProxyService;
  saas: boolean;
  agentRequired: boolean;
}) {
  let agentCheck: Promise<boolean> | undefined;

  app.get("/api/healthz", (_req, res) => {
    if (options.saas) markSaasResponse(res);
    writeJson(res, 200, { ok: true });
  });

  app.get("/api/readyz", async (_req, res) => {
    if (options.saas) markSaasResponse(res);
    let ready = true;
    if (options.agentRequired) {
      // 重叠的探针共享同一次上游请求，下一次探针重新检查。
      agentCheck ??= options.agentProxy.isReady(AbortSignal.timeout(2_000))
        .finally(() => { agentCheck = undefined; });
      ready = await agentCheck;
    }
    if (!res.destroyed) writeJson(res, ready ? 200 : 503, { ok: ready, ready });
  });
}
