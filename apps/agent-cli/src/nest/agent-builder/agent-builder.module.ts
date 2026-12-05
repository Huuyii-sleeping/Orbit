import { Body, Controller, HttpCode, Inject, Module, Post, Res, type DynamicModule } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import type { AgentBuilderEvent, AgentBuilderTurnInput } from "@orbit/runtime-contracts";
import { MastraAgentBuilderAdapter } from "../../mastra/builder/agent-builder-adapter.js";
import type { Mastra } from "@mastra/core/mastra";
import { ORBIT_MASTRA_MEMORY_KEY } from "../../mastra/memory/factory.js";

@Controller("agent-builder")
class AgentBuilderRuntimeController {
  constructor(@Inject(MastraAgentBuilderAdapter) private readonly adapter: MastraAgentBuilderAdapter) {}
  @Post("turn")
  @HttpCode(200)
  async turn(@Body() input: AgentBuilderTurnInput, @Res() res: ServerResponse) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("搭建响应超时，请重试。")), 60_000);
    const close = () => controller.abort();
    res.once("close", close);
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    const emit = (event: AgentBuilderEvent) => { if (!res.destroyed) res.write(`${JSON.stringify(event)}\n`); };
    try { emit({ type: "result", result: await this.adapter.turn(input, emit, controller.signal) }); }
    catch (error) { emit({ type: "error", message: error instanceof Error ? error.message : "搭建失败" }); }
    finally { clearTimeout(timer); res.off("close", close); res.end(); }
  }
}
/** 独立搭建领域入口，复用共享 Mastra 与 Memory，不暴露通用宿主工具。 */
@Module({})
export class AgentBuilderRuntimeModule {
  static register(mastra: Mastra): DynamicModule {
    return { module: AgentBuilderRuntimeModule, controllers: [AgentBuilderRuntimeController], providers: [{ provide: MastraAgentBuilderAdapter, useFactory: () => {
      return new MastraAgentBuilderAdapter({ mastra, memory: mastra.listMemory()?.[ORBIT_MASTRA_MEMORY_KEY] });
    } }] };
  }
}
