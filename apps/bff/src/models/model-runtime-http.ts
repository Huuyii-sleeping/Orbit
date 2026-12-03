import { Router, json, type Express } from "express";
import { decodeServiceTenant, matchesAgentServiceToken, runWithServiceTenant, SERVICE_TENANT_HEADER } from "@orbit/service-auth";
import { writeJson, errorPayload } from "../http/http-utils.js";
import { ModelInvocationsService } from "./model-invocations.service.js";
import { OrganizationModelConnectionError } from "./organization-model-connection-input.js";

/** 专用服务入口在 OIDC 前终止路由；仅受信 Agent Bearer + 单一可信租户 header 可访问。 */
export function mountModelRuntimeHttp(app: Express, service: ModelInvocationsService, token: string) {
  const router = Router();
  router.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const headers = req.headersDistinct;
    if (headers.authorization?.length !== 1 || !matchesAgentServiceToken(headers.authorization[0], token)
      || headers[SERVICE_TENANT_HEADER]?.length !== 1) {
      writeJson(res, 401, errorPayload("MODEL_SERVICE_AUTH_REQUIRED", "Trusted model service identity is required")); return;
    }
    try {
      const identity = decodeServiceTenant(headers[SERVICE_TENANT_HEADER]![0]!);
      runWithServiceTenant(identity, next);
    } catch { writeJson(res, 401, errorPayload("MODEL_SERVICE_AUTH_REQUIRED", "Trusted model service identity is required")); }
  });
  router.use(json({ limit: 8192, inflate: false, strict: true }));
  const respond = (res: Parameters<typeof writeJson>[0], action: () => unknown) => {
    try { writeJson(res, 200, { ok: true, data: action() }); }
    catch (error) {
      if (error instanceof OrganizationModelConnectionError) {
        if (error.statusCode === 429) res.setHeader("Retry-After", "60");
        writeJson(res, error.statusCode, errorPayload(error.code, error.message)); return;
      }
      writeJson(res, 503, errorPayload("MODEL_CONTROL_UNAVAILABLE", "Model control service is unavailable"));
    }
  };
  router.post("/invocations", (req, res) => respond(res, () => service.begin(req.body)));
  router.post("/invocations/:id/complete", (req, res) => respond(res, () => { service.complete(String(req.params.id), req.body); return {}; }));
  router.use((_req, res) => writeJson(res, 404, errorPayload("NOT_FOUND", "Not found")));
  router.use((_error: unknown, _req: unknown, res: Parameters<typeof writeJson>[0], _next: unknown) => {
    writeJson(res, 400, errorPayload("MODEL_INVOCATION_INVALID", "Invalid model invocation request"));
  });
  app.use("/internal/models", router);
}
