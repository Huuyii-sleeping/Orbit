import { Module, type DynamicModule } from "@nestjs/common";
import { SopDatabase } from "../storage/sop-database.js";
import { OrganizationOperationsService } from "../identity/organization-operations.service.js";
import { OpenBaoModelCredentials } from "./openbao-model-credentials.js";
import { OrganizationModelConnectionError } from "./organization-model-connection-input.js";
import { OrganizationModelConnectionsRepository } from "./organization-model-connections.repository.js";
import { OrganizationModelConnectionsService, type OrganizationModelCredentials } from "./organization-model-connections.service.js";
import { OrganizationModelConnectionsController } from "./organization-model-connections.controller.js";
import { ModelInvocationsService } from "./model-invocations.service.js";

/** 部署缺少 OpenBao 配置时拒绝创建组织连接，绝不借用本机密钥文件。 */
export function configuredModelCredentials(env = process.env): OrganizationModelCredentials {
  const { OPENBAO_ADDR, OPENBAO_MODEL_MOUNT, OPENBAO_TOKEN_FILE } = env;
  if (!OPENBAO_ADDR && !OPENBAO_MODEL_MOUNT && !OPENBAO_TOKEN_FILE) return {
    async verify() { throw new OrganizationModelConnectionError(503, "MODEL_CREDENTIAL_UNAVAILABLE", "组织凭据服务尚未配置。"); },
  };
  if (!OPENBAO_ADDR || !OPENBAO_MODEL_MOUNT || !OPENBAO_TOKEN_FILE) throw new Error("OpenBao model credentials configuration is incomplete");
  return new OpenBaoModelCredentials({ baseURL: OPENBAO_ADDR, mount: OPENBAO_MODEL_MOUNT, tokenFile: OPENBAO_TOKEN_FILE });
}

/** 产品库保存元数据；凭据仍由外部 OpenBao 管理，当前 HTTP 白名单保持关闭。 */
@Module({})
export class OrganizationModelConnectionsModule {
  static register(database: DynamicModule, credentials?: OrganizationModelCredentials): DynamicModule {
    return {
      module: OrganizationModelConnectionsModule, imports: [database], controllers: [OrganizationModelConnectionsController],
      providers: [OrganizationOperationsService, OrganizationModelConnectionsRepository, {
        provide: ModelInvocationsService, inject: [SopDatabase, OrganizationModelConnectionsRepository],
        useFactory: (storage: SopDatabase, models: OrganizationModelConnectionsRepository) => new ModelInvocationsService(storage, models),
      }, {
        provide: OrganizationModelConnectionsService, inject: [OrganizationModelConnectionsRepository, OrganizationOperationsService],
        useFactory: (repository: OrganizationModelConnectionsRepository, operations: OrganizationOperationsService) =>
          new OrganizationModelConnectionsService(repository, operations, credentials ?? configuredModelCredentials()),
      }],
      exports: [OrganizationModelConnectionsService],
    };
  }
}
