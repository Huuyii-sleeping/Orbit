import { Controller, Get, Post, Put, Body, Param, Inject, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { OrganizationAgentsService } from "./organization-agents.service.js";
import { OrganizationSessionError } from "../sessions/organization-sessions.errors.js";
import { OrganizationSkillError } from "../skills/organization-skill-package.js";
import { OrganizationAuthorizationError } from "../identity/organization-authorization.js";
import { OrganizationModelConnectionError } from "../models/organization-model-connection-input.js";
import { writeJson, errorPayload } from "../http/http-utils.js";

/** 只开放组织无工具版本的配置 API，不能触发本机工具目录或试跑。 */
@Controller("/api/organization-agents")
export class OrganizationAgentsController {
  constructor(@Inject(OrganizationAgentsService) private readonly service: OrganizationAgentsService) {}
  @Get() list(@Res() res: ServerResponse) { return this.respond(res, () => this.service.list()); }
  @Post() create(@Body() body: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.service.save(body), 201); }
  @Put(":id") save(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.service.save(body, id)); }
  @Get(":id/versions") versions(@Param("id") id: string, @Res() res: ServerResponse) { return this.respond(res, () => this.service.listVersions(id)); }
  @Post(":id/versions") publish(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.service.publish(id, body), 201); }
  private async respond(res: ServerResponse, operation: () => unknown, status = 200) {
    try { writeJson(res, status, { ok: true, data: await operation() }); }
    catch (error) {
      if (error instanceof OrganizationSkillError || error instanceof OrganizationSessionError || error instanceof OrganizationAuthorizationError || error instanceof OrganizationModelConnectionError) writeJson(res, error.statusCode, errorPayload(error.code, error.message));
      else writeJson(res, 503, errorPayload("AGENT_UNAVAILABLE", "Agent 配置服务不可用。"));
    }
  }
}
