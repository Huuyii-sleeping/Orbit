import { Module, type DynamicModule } from "@nestjs/common";
import { AgentProxyService } from "../runtime-connection/agent-proxy.service.js";
import { OrganizationOperationsService } from "../identity/organization-operations.service.js";
import { OrganizationAuthorizationModule } from "../identity/organization-authorization.module.js";
import { AGENT_VERSION_REPOSITORY, type AgentVersionRepository } from "../agents/agent-version.repository.js";
import { OrganizationModelConnectionsRepository } from "../models/organization-model-connections.repository.js";
import { OrganizationSessionsController } from "./organization-sessions.controller.js";
import { OrganizationSessionsService } from "./organization-sessions.service.js";
import { OrganizationSessionsRepository } from "./organization-sessions.repository.js";
import { OrganizationChatProxyService } from "./organization-chat-proxy.service.js";
import { OrganizationSessionCleanupService } from "./organization-session-cleanup.service.js";
import { OrganizationAgentsController } from "../agents/organization-agents.controller.js";
import { OrganizationAgentsService } from "../agents/organization-agents.service.js";
import { AgentProfileRepository } from "../agents/agent-profile.repository.js";
import { OrganizationSkillsService } from "../skills/organization-skills.service.js";
import { SopDatabase } from "../storage/sop-database.js";

/** 产品授权与聊天 Runtime 的独立装配，所有依赖显式声明。 */
@Module({})
export class OrganizationSessionsModule {
  static register(options: { database: DynamicModule; versions: DynamicModule; runtime: DynamicModule; store: DynamicModule; skills: DynamicModule; cleanupEnabled?: boolean }): DynamicModule {
    return { module: OrganizationSessionsModule, imports: [options.skills, options.store, options.database, options.versions, options.runtime, OrganizationAuthorizationModule.register(options.database)],
      controllers: [OrganizationSessionsController, OrganizationAgentsController], providers: [OrganizationSessionsRepository, OrganizationModelConnectionsRepository, AgentProfileRepository, {
        provide: OrganizationAgentsService, inject: [AgentProfileRepository, AGENT_VERSION_REPOSITORY, OrganizationOperationsService, OrganizationModelConnectionsRepository, SopDatabase, OrganizationSkillsService],
        useFactory: (profiles: AgentProfileRepository, versions: AgentVersionRepository, operations: OrganizationOperationsService, models: OrganizationModelConnectionsRepository, storage: SopDatabase, skills: OrganizationSkillsService) => new OrganizationAgentsService(profiles, versions, operations, models, storage, skills),
      }, {
        provide: OrganizationSessionsService, inject: [OrganizationSessionsRepository, OrganizationOperationsService, AGENT_VERSION_REPOSITORY, OrganizationModelConnectionsRepository, OrganizationSkillsService],
        useFactory: (sessions: OrganizationSessionsRepository, operations: OrganizationOperationsService, versions: AgentVersionRepository, models: OrganizationModelConnectionsRepository, skills: OrganizationSkillsService) => new OrganizationSessionsService(sessions, operations, versions, models, skills),
      }, {
        provide: OrganizationChatProxyService, inject: [OrganizationSessionsService, AgentProxyService, OrganizationOperationsService],
        useFactory: (sessions: OrganizationSessionsService, agent: AgentProxyService, operations: OrganizationOperationsService) => new OrganizationChatProxyService(sessions, agent, operations),
      }, {
        provide: OrganizationSessionCleanupService, inject: [OrganizationSessionsRepository, AgentProxyService],
        useFactory: (sessions: OrganizationSessionsRepository, agent: AgentProxyService) => new OrganizationSessionCleanupService(sessions, agent, options.cleanupEnabled === true),
      }], exports: [OrganizationSessionsService] };
  }
}
