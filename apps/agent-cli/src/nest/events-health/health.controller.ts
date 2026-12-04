import { Controller, Get, Inject, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import type { AgentService } from "../../service-api/index.js";
import { writeJson } from "../http.js";
import { OrbitShutdownService } from "../orbit-shutdown.service.js";
import { AGENT_RUNTIME_INFO } from "../tokens.js";

@Controller()
export class HealthController {
  constructor(
    @Inject(AGENT_RUNTIME_INFO) private readonly service: Pick<AgentService, "runtimeInfo" | "bridgeManifest">,
    @Inject(OrbitShutdownService) private readonly shutdown: OrbitShutdownService,
  ) {}

  @Get("health")
  async health(): Promise<Record<string, unknown>> {
    return { ok: true, status: "ok", runtime: await this.service.runtimeInfo() };
  }

  @Get("ready")
  async ready(@Res() res: ServerResponse): Promise<void> {
    if (!this.shutdown.isDraining) {
      const runtime = await this.service.runtimeInfo();
      if (!this.shutdown.isDraining) {
        writeJson(res, 200, { ok: true, ready: true, status: "ready", runtime });
        return;
      }
    }
    writeJson(res, 503, { ok: false, ready: false, status: "draining" });
  }

  @Get("info")
  async info(): Promise<Record<string, unknown>> {
    return {
      ok: true,
      name: "agent-cli",
      version: "0.1.0",
      bridge: this.service.bridgeManifest(),
      runtime: await this.service.runtimeInfo(),
    };
  }

}
