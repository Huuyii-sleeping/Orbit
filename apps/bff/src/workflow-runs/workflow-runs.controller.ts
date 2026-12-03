import { OrganizationModelConnectionError } from "../models/organization-model-connection-input.js";
import { OrganizationAuthorizationError } from "../identity/organization-authorization.js";
import { WorkflowResourceLimitError } from "@orbit/workflow-core";
import { Body, Controller, Get, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import type { IncomingMessage, ServerResponse } from "node:http";
import { errorPayload, writeJson } from "../http/http-utils.js";
import { WorkflowRunControlError } from "./workflow-runs.errors.js";
import { WorkflowRunsService } from "./workflow-runs.service.js";
import type { ResumeWorkflowRunInput, StartWorkflowRunInput } from "./workflow-runs.types.js";

async function respond(res: ServerResponse, statusCode: number, action: () => Promise<unknown>): Promise<void> {
  try {
    writeJson(res, statusCode, { ok: true, data: await action() });
  } catch (error) {
    if (error instanceof OrganizationModelConnectionError || error instanceof WorkflowRunControlError || error instanceof OrganizationAuthorizationError || error instanceof WorkflowResourceLimitError) {
      if (error instanceof WorkflowRunControlError && (error.statusCode === 429 || error.metadata.retryAfterSeconds !== undefined)) {
        res.setHeader("Retry-After", String(error.metadata.retryAfterSeconds ?? 60));
      }
      writeJson(res, error.statusCode, errorPayload(error.code, error.message, "metadata" in error ? error.metadata : {}));
      return;
    }
    writeJson(res, 500, errorPayload("WORKFLOW_RUN_INTERNAL_ERROR", error instanceof Error ? error.message : String(error)));
  }
}

/** 工作流启动、查询、取消和事件流的薄 REST 控制器。 */
@Controller("/api/workflow-runs")
export class WorkflowRunsController {
  constructor(@Inject(WorkflowRunsService) private readonly service: WorkflowRunsService) {}

  @Post()
  start(@Body() body: StartWorkflowRunInput, @Res() res: ServerResponse): Promise<void> {
    return respond(res, 201, () => this.service.start(body));
  }

  @Get()
  list(@Query() { workflowId, limit, cursor }: Record<string, unknown>, @Res() res: ServerResponse): Promise<void> {
    return respond(res, 200, async () => limit === undefined && cursor === undefined
      ? this.service.list(workflowId)
      : this.service.listPage(workflowId, limit, cursor));
  }

  @Get(":id/events")
  async events(@Param("id") id: string, @Req() req: IncomingMessage, @Res() res: ServerResponse): Promise<void> {
    try {
      await this.service.stream(id, req, res);
    } catch (error) {
      if (error instanceof WorkflowRunControlError || error instanceof OrganizationAuthorizationError) {
        writeJson(res, error.statusCode, errorPayload(error.code, error.message, "metadata" in error ? error.metadata : {}));
        return;
      }
      writeJson(res, 500, errorPayload("WORKFLOW_RUN_INTERNAL_ERROR", error instanceof Error ? error.message : String(error)));
    }
  }

  @Post(":id/cancel")
  cancel(@Param("id") id: string, @Res() res: ServerResponse): Promise<void> {
    return respond(res, 202, () => this.service.cancel(id));
  }

  @Post(":id/resume")
  resume(@Param("id") id: string, @Body() body: ResumeWorkflowRunInput, @Res() res: ServerResponse): Promise<void> {
    return respond(res, 200, () => this.service.resume(id, body));
  }

  @Get(":id/definition")
  definition(@Param("id") id: string, @Res() res: ServerResponse): Promise<void> {
    return respond(res, 200, async () => this.service.definition(id));
  }

  @Get(":id")
  get(@Param("id") id: string, @Res() res: ServerResponse): Promise<void> {
    return respond(res, 200, () => this.service.get(id));
  }
}
