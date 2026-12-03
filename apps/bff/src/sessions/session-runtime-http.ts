import { Router, type Express } from "express";
import { decodeServiceTenant, matchesAgentServiceToken, runWithServiceTenant, SERVICE_TENANT_HEADER } from "@orbit/service-auth";
import { writeJson, errorPayload } from "../http/http-utils.js";
import { OrganizationSessionsService } from "./organization-sessions.service.js";
import { OrganizationSkillError } from "../skills/organization-skill-package.js";
import { OrganizationSessionError } from "./organization-sessions.errors.js";

/** 与模型控制回调分开的受信会话授权入口，不接受浏览器 Cookie 或用户自报的共享状态。 */
export function mountSessionRuntimeHttp(app: Express, sessions: OrganizationSessionsService, token: string) {
  const router = Router();
  router.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.headersDistinct.authorization?.length !== 1 || !matchesAgentServiceToken(req.headers.authorization, token)
      || req.headersDistinct[SERVICE_TENANT_HEADER]?.length !== 1) { writeJson(res, 401, errorPayload("SESSION_AUTH_REQUIRED", "Trusted session identity is required")); return; }
    try { runWithServiceTenant(decodeServiceTenant(req.headersDistinct[SERVICE_TENANT_HEADER]![0]!), next); }
    catch { writeJson(res, 401, errorPayload("SESSION_AUTH_REQUIRED", "Trusted session identity is required")); }
  });
  router.get("/:id/access", (req, res) => {
    try {
      const purpose = req.query.purpose ?? "execute";
      if (purpose !== "read" && purpose !== "execute") throw new OrganizationSessionError(400, "SESSION_INPUT_INVALID", "会话访问目的无效。");
      writeJson(res, 200, { ok: true, data: sessions.execution(String(req.params.id), purpose) });
    }
    catch (error) { writeJson(res, (error instanceof OrganizationSessionError || error instanceof OrganizationSkillError) ? error.statusCode : 503,
      errorPayload((error instanceof OrganizationSessionError || error instanceof OrganizationSkillError) ? error.code : "SESSION_CONTROL_UNAVAILABLE", "Session access is unavailable")); }
  });
  router.use((_req, res) => writeJson(res, 404, errorPayload("NOT_FOUND", "Not found")));
  app.use("/internal/sessions", router);
}
