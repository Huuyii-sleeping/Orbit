import { Module, type DynamicModule } from "@nestjs/common";
import { OrganizationAuthorizationModule } from "../identity/organization-authorization.module.js";
import { OrganizationOperationsService } from "../identity/organization-operations.service.js";
import { SopDatabase } from "../storage/sop-database.js";
import { OrganizationSkillLifecycleRepository } from "./organization-skill-lifecycle.repository.js";
import { OrganizationSkillsRepository } from "./organization-skills.repository.js";
import { OrganizationSkillsService } from "./organization-skills.service.js";
import { OrganizationSkillsController } from "./organization-skills.controller.js";

/** 独立组织技能目录，只依赖产品 SQLite 与组织权限。 */
@Module({})
export class OrganizationSkillsModule {
  static register(database: DynamicModule, enabled: boolean): DynamicModule {
    return { module: OrganizationSkillsModule, imports: [database, OrganizationAuthorizationModule.register(database)],
      controllers: [OrganizationSkillsController], providers: [OrganizationSkillsRepository, {
        provide: OrganizationSkillsService, inject: [OrganizationSkillsRepository, OrganizationOperationsService, SopDatabase],
        useFactory: (repository: OrganizationSkillsRepository, operations: OrganizationOperationsService, storage: SopDatabase) => new OrganizationSkillsService(repository, operations, enabled, new OrganizationSkillLifecycleRepository(storage, repository)),
      }], exports: [OrganizationSkillsService] };
  }
}
