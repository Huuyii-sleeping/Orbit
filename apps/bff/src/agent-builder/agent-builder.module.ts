import { Module, type DynamicModule } from "@nestjs/common";
import { AgentBuilderController } from "./agent-builder.controller.js";
import { AgentBuilderService } from "./agent-builder.service.js";

/** 搭建会话归产品域，复用 Agent、Skill、Runtime 与本地事务存储。 */
@Module({})
export class AgentBuilderModule {
  static register(imports: DynamicModule[]): DynamicModule {
    return { module: AgentBuilderModule, imports, controllers: [AgentBuilderController], providers: [AgentBuilderService] };
  }
}
