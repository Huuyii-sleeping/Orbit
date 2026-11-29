import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { writeJson, errorPayload } from "../http/http-utils.js";
import { OrganizationAuthorizationError } from "../identity/organization-authorization.js";
import { OrganizationModelConnectionError } from "./organization-model-connection-input.js";
import { OrganizationModelConnectionsService } from "./organization-model-connections.service.js";
import { ModelInvocationsService } from "./model-invocations.service.js";
import { requireOrganizationPermission } from "../identity/organization-authorization.js";

async function respond(res: ServerResponse, status: number, action: () => unknown) {
  try { writeJson(res, status, { ok: true, data: await action() }); }
  catch (error) {
    if (error instanceof OrganizationModelConnectionError || error instanceof OrganizationAuthorizationError) {
      writeJson(res, error.statusCode, errorPayload(error.code, error.message)); return;
    }
    writeJson(res, 500, errorPayload("MODEL_CONNECTION_INTERNAL_ERROR", "模型连接操作失败。"));
  }
}

/** SaaS 模型控制面薄适配；仍被默认关闭的能力白名单拦截，不代理本机目录。 */
@Controller("/api/organization-model-connections")
export class OrganizationModelConnectionsController {
  constructor(@Inject(OrganizationModelConnectionsService) private readonly service: OrganizationModelConnectionsService,
    @Inject(ModelInvocationsService) private readonly invocations: ModelInvocationsService) {}

  @Get("usage/today")
  usage(@Res() res: ServerResponse) { return respond(res, 200, () => { requireOrganizationPermission("model.read"); return this.invocations.usage(); }); }

  @Get()
  list(@Query("limit") limit: string | undefined, @Query("cursor") cursor: string | undefined,
    @Query("deleted") deleted: string | undefined, @Res() res: ServerResponse) {
    return respond(res, 200, () => {
      if (deleted !== undefined && deleted !== "true" && deleted !== "false") throw new OrganizationModelConnectionError(400, "MODEL_CONNECTION_INVALID", "deleted 无效。");
      return this.service.list({ ...(limit !== undefined ? { limit: Number(limit) } : {}), ...(cursor !== undefined ? { cursor } : {}), deleted: deleted === "true" });
    });
  }

  @Get(":id")
  get(@Param("id") id: string, @Res() res: ServerResponse) { return respond(res, 200, () => this.service.get(id)); }

  @Post()
  create(@Body() body: unknown, @Res() res: ServerResponse) { return respond(res, 201, () => this.service.create(body)); }

  @Patch(":id")
  update(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) { return respond(res, 200, () => this.service.update(id, body)); }

  @Delete(":id")
  remove(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) { return respond(res, 200, () => this.service.setDeleted(id, body, true)); }

  @Post(":id/restore")
  restore(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) { return respond(res, 200, () => this.service.setDeleted(id, body, false)); }
}
