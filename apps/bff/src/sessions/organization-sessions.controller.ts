import { Controller, Inject, Get, Post, Patch, Delete, Body, Param, Query, Req, Res } from "@nestjs/common";
import type { IncomingMessage, ServerResponse } from "node:http";
import { OrganizationSessionsService } from "./organization-sessions.service.js";
import { OrganizationChatProxyService } from "./organization-chat-proxy.service.js";
import { OrganizationSkillError } from "../skills/organization-skill-package.js";
import { OrganizationSessionError } from "./organization-sessions.errors.js";
import { OrganizationAuthorizationError } from "../identity/organization-authorization.js";
import { OrganizationModelConnectionError } from "../models/organization-model-connection-input.js";
import { writeJson, errorPayload } from "../http/http-utils.js";

async function respond(res: ServerResponse, operation: () => unknown, status = 200) {
  try { const data = await operation(); if (!res.headersSent) writeJson(res, status, { ok: true, data }); }
  catch (error) {
    if (res.headersSent || res.destroyed) { res.destroy(); return; }
    if (error instanceof OrganizationSkillError || error instanceof OrganizationSessionError || error instanceof OrganizationAuthorizationError || error instanceof OrganizationModelConnectionError) {
      if (error.statusCode === 429) res.setHeader("Retry-After", "60"); writeJson(res, error.statusCode, errorPayload(error.code, error.message));
    } else writeJson(res, 503, errorPayload("SESSION_UNAVAILABLE", "会话服务不可用。"));
  }
}

/** 独立 SaaS 会话入口，不复用本机 /api/sessions 协议或其全局缓存。 */
@Controller("/api/organization-sessions")
export class OrganizationSessionsController {
  constructor(@Inject(OrganizationSessionsService) private readonly sessions: OrganizationSessionsService,
    @Inject(OrganizationChatProxyService) private readonly chat: OrganizationChatProxyService) {}
  @Get() list(@Query("limit") limit: string | undefined, @Query("cursor") cursor: string | undefined, @Res() res: ServerResponse) {
    return respond(res, () => this.sessions.list({ ...(limit === undefined ? {} : { limit: Number(limit) }), cursor }));
  }
  @Post() create(@Body() body: unknown, @Res() res: ServerResponse) { return respond(res, () => this.sessions.create(body), 201); }
  @Get(":id") get(@Param("id") id: string, @Res() res: ServerResponse) { return respond(res, () => this.sessions.get(id)); }
  @Patch(":id/visibility") visibility(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) { return respond(res, () => this.sessions.changeVisibility(id, body)); }
  @Delete(":id") remove(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) { return respond(res, () => this.sessions.remove(id, body)); }
  @Get(":id/history") history(@Param("id") id: string, @Res() res: ServerResponse) { return respond(res, () => this.chat.request(id, "history")); }
  @Post(":id/messages") send(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) { return respond(res, () => this.chat.request(id, "messages", body), 202); }
  @Post(":id/compact") compact(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) { return respond(res, () => this.chat.request(id, "compact", body), 202); }
  @Get(":id/runs/:runId") run(@Param("id") id: string, @Param("runId") runId: string, @Res() res: ServerResponse) { return respond(res, () => this.chat.request(id, "run", undefined, runId)); }
  @Post(":id/runs/:runId/cancel") cancel(@Param("id") id: string, @Param("runId") runId: string, @Res() res: ServerResponse) { return respond(res, () => this.chat.request(id, "cancel", undefined, runId)); }
  @Get(":id/runs/:runId/events") events(@Param("id") id: string, @Param("runId") runId: string, @Req() req: IncomingMessage, @Res() res: ServerResponse) { return respond(res, () => this.chat.stream(id, runId, req, res)); }
}
