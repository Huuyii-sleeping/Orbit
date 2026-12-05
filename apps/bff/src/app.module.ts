import { AgentBuilderModule } from "./agent-builder/agent-builder.module.js";
import { Module } from "@nestjs/common";
import type { AgentProxyOptions } from "./runtime-connection/agent-proxy.service.js";
import { AgentsModule } from "./agents/agents.module.js";
import { AgentVersionStorageModule } from "./agents/agent-version-storage.module.js";
import type { LocalStoreOptions } from "./storage/local-store.service.js";
import { RuntimeModule } from "./runtime-connection/runtime.module.js";
import { SessionsModule } from "./sessions/sessions.module.js";
import type { SkillRegistryOptions } from "./skills/skill-registry.service.js";
import { SkillsModule } from "./skills/skills.module.js";
import { LocalStoreModule } from "./storage/local-store.module.js";
import { ProductDatabaseModule } from "./storage/product-database.module.js";
import { SopsModule, type SopsModuleOptions } from "./sops/sops.module.js";
import { WorkflowRunsModule } from "./workflow-runs/workflow-runs.module.js";
import { WorkspaceModule } from "./workspace/workspace.module.js";
import { ModelsModule } from "./models/models.module.js";
import { IdentityModule } from "./identity/identity.module.js";
import { OrganizationModelConnectionsModule } from "./models/organization-model-connections.module.js";
import { OrganizationSkillsModule } from "./skills/organization-skills.module.js";
import { OrganizationSessionsModule } from "./sessions/organization-sessions.module.js";

/** BFF 进程启动配置，各领域仅接收自己需要的配置和共享资源。 */
export type AppModuleOptions = AgentProxyOptions & LocalStoreOptions & SkillRegistryOptions & SopsModuleOptions & { organizationChatEnabled?: boolean; organizationSkillsEnabled?: boolean };

/** 只装配业务模块和共享资源，不注册业务 controller 或 service。 */
@Module({})
export class AppModule {
  static register(options: AppModuleOptions) {
    const store = LocalStoreModule.register(options);
    const database = ProductDatabaseModule.register(options);
    const versions = AgentVersionStorageModule.register(database);
    const runtime = RuntimeModule.register(options);
    const skills = SkillsModule.register(options, store);
    const organizationSkills = OrganizationSkillsModule.register(database, options.organizationSkillsEnabled === true);
    const sops = SopsModule.register(options, database, versions);
    const runs = WorkflowRunsModule.register({ runtime, database, versions, sops });
    const agents = AgentsModule.register({ store, database, versions, skills, runs, runtime });
    return {
      module: AppModule,
      imports: [
        ...(options.requireTenantContext ? [IdentityModule] : []),
        runtime,
        ModelsModule.register(runtime),
        ...(options.requireTenantContext ? [OrganizationModelConnectionsModule.register(database)] : []),
        ...(options.requireTenantContext ? [OrganizationSessionsModule.register({ database, versions, runtime, store, skills: organizationSkills, cleanupEnabled: options.organizationChatEnabled })] : []),
        WorkspaceModule.register(store),
        SessionsModule.register(runtime),
        skills,
        sops,
        runs,
        agents,
        AgentBuilderModule.register([store, agents, skills, runtime]),
      ],
    };
  }
}
