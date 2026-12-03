import type { OrganizationSkillTransition } from "@orbit/runtime-contracts";
import { Controller, Get, Post, Body, Param, Query, Inject, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { OrganizationSkillsService } from "./organization-skills.service.js";
import { OrganizationSkillError } from "./organization-skill-package.js";
import { OrganizationAuthorizationError } from "../identity/organization-authorization.js";
import { writeJson, errorPayload } from "../http/http-utils.js";

/** 说明型技能独立接口，不能调用旧全局 Registry 或安装执行目录。 */
@Controller("/api/organization-skills")
export class OrganizationSkillsController {
  constructor(@Inject(OrganizationSkillsService) private readonly service: OrganizationSkillsService) {}
  @Get() list(@Query() query: Record<string, unknown>, @Res() res: ServerResponse) { return this.respond(res, () => this.service.list(query)); }
  @Post() upload(@Body() body: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.service.upload(body), 201); }
  @Get(":reference") get(@Param("reference") reference: string, @Res() res: ServerResponse) { return this.respond(res, () => this.service.get(reference)); }
  @Get(":reference/package") download(@Param("reference") reference: string, @Res() res: ServerResponse) { return this.respond(res, () => this.service.download(reference)); }
  @Get(":reference/references") references(@Param("reference") reference: string, @Res() res: ServerResponse) { return this.respond(res, () => this.service.references(reference)); }
  @Post(":reference/lifecycle/:action") transition(@Param("reference") reference: string, @Param("action") action: OrganizationSkillTransition, @Body() body: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.service.transition(reference, action, body)); }
  @Post(":reference/publish") publish(@Param("reference") reference: string, @Body() body: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.service.publish(reference, body)); }
  private async respond(res: ServerResponse, operation: () => unknown, status = 200) {
    res.setHeader("Cache-Control", "no-store");
    try { writeJson(res, status, { ok: true, data: await operation() }); }
    catch (error) {
      if (error instanceof OrganizationSkillError || error instanceof OrganizationAuthorizationError) writeJson(res, error.statusCode, errorPayload(error.code, error.message));
      else writeJson(res, 503, errorPayload("SKILL_UNAVAILABLE", "组织技能服务不可用。"));
    }
  }
}
