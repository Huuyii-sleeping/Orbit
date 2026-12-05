import { Body, Controller, HttpCode, Get, Inject, Param, Patch, Post, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import type { AgentBuilderEvent } from "@orbit/runtime-contracts";
import { writeJson, errorPayload } from "../http/http-utils.js";
import { AgentBuilderError, AgentBuilderService } from "./agent-builder.service.js";

/** 搭建会话与用户草稿之间的薄 HTTP 边界。 */
@Controller("/api/agent-builder")
export class AgentBuilderController {
  constructor(@Inject(AgentBuilderService) private readonly service: AgentBuilderService) {}
  @Get("catalog") catalog(@Res() res: ServerResponse) { return this.respond(res, () => this.service.catalog()); }
  @Get("sessions") list(@Res() res: ServerResponse) { return this.respond(res, () => this.service.list()); }
  @Post("sessions") create(@Body() body: { modelId: string; agentId?: string }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.create(body)); }
  @Get("sessions/:id") get(@Param("id") id: string, @Res() res: ServerResponse) { return this.respond(res, () => this.service.get(id)); }
  @Patch("sessions/:id/plan") plan(@Param("id") id: string, @Body() body: { revision: number; plan: unknown }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.updatePlan(id, body.revision, body.plan)); }
  @Post("sessions/:id/apply") apply(@Param("id") id: string, @Body() body: { revision: number }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.apply(id, body.revision)); }
  @Post("sessions/:id/messages")
  @HttpCode(200)
  async turn(@Param("id") id: string, @Body() body: { revision: number; modelId: string; message: string; turnId: string }, @Res() res: ServerResponse) {
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once("close", close);
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    const emit = (event: AgentBuilderEvent) => { if (!res.destroyed) res.write(`${JSON.stringify(event)}\n`); };
    try { await this.service.turn(id, body, emit, controller.signal); }
    catch (error) {
      if (!controller.signal.aborted) emit({ type: "error", message: error instanceof AgentBuilderError ? error.message : "搭建操作失败，请重新加载会话后重试。" });
    } finally { res.off("close", close); res.end(); }
  }
  private async respond(res: ServerResponse, action: () => Promise<unknown>) {
    try { writeJson(res, 200, { ok: true, data: await action() }); }
    catch (error) {
      if (error instanceof AgentBuilderError) writeJson(res, error.status, errorPayload(error.code, error.message));
      else writeJson(res, 500, errorPayload("BUILDER_FAILED", "搭建操作失败，当前方案仍保留。"));
    }
  }
}
