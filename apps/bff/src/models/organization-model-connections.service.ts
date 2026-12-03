import { randomUUID } from "node:crypto";
import type { OrganizationModelCredential } from "@orbit/runtime-contracts";
import { OrganizationOperationsService } from "../identity/organization-operations.service.js";
import { OrganizationAuthorizationError, type OrganizationPermission } from "../identity/organization-authorization.js";
import { OrganizationModelConnectionsRepository } from "./organization-model-connections.repository.js";
import { OrganizationModelConnectionError, parseModelRevision, parseOrganizationModelInput } from "./organization-model-connection-input.js";

/** 创建和更新只验证固定版本存在，不把密钥值带入产品服务。 */
export interface OrganizationModelCredentials { verify(reference: OrganizationModelCredential): Promise<void> }

/** 组织控制面规则；未接入浏览器白名单或 Runtime 执行，不回退本机模型目录。 */
export class OrganizationModelConnectionsService {
  constructor(private readonly repository: OrganizationModelConnectionsRepository,
    private readonly operations: OrganizationOperationsService, private readonly credentials: OrganizationModelCredentials) {}

  list(input?: { limit?: number; cursor?: string; deleted?: boolean }) {
    this.require("model.read"); return this.repository.list(input);
  }

  get(id: string) { this.require("model.read"); return this.repository.current(id); }

  /** 已授权的模型使用方按不可变引用读取配置；执行时仍须再验证凭据有效性和出口。 */
  forUse(reference: string) {
    this.require("model.use"); return this.repository.forUse(reference);
  }

  async create(input: unknown) {
    this.require("model.manage");
    const parsed = parseOrganizationModelInput(input);
    this.repository.assertCapacity(true);
    await this.credentials.verify(parsed.credential);
    const id = randomUUID();
    return this.operations.mutate({ type: "model-connection", id }, "model.create", () => this.repository.create(parsed, id), "model.manage");
  }

  async update(id: string, input: unknown) {
    this.require("model.manage");
    const { expectedRevision, fields } = parseModelRevision(input);
    const current = this.repository.current(id, expectedRevision);
    if (current.deletedAt !== undefined) throw new OrganizationModelConnectionError(409, "MODEL_CONNECTION_DELETED", "模型连接已停用。");
    const parsed = parseOrganizationModelInput(fields);
    this.repository.assertCapacity(false);
    await this.credentials.verify(parsed.credential);
    // 远端检查后再次在写事务内比较 revision，禁止异步窗口中的旧更新覆盖新配置。
    return this.operations.mutate({ type: "model-connection", id }, "model.update", () => this.repository.update(id, expectedRevision, parsed), "model.manage");
  }

  setDeleted(id: string, input: unknown, deleted: boolean) {
    this.require("model.manage");
    const { expectedRevision, fields } = parseModelRevision(input);
    if (Object.keys(fields).length) throw new OrganizationModelConnectionError(400, "MODEL_CONNECTION_INVALID", "生命周期操作仅接受 expectedRevision。");
    this.repository.current(id, expectedRevision);
    return this.operations.mutate({ type: "model-connection", id }, deleted ? "model.delete" : "model.restore",
      () => this.repository.setDeleted(id, expectedRevision, deleted), "model.manage");
  }

  private require(permission: OrganizationPermission) {
    // 该服务只处理租户连接；显式本地部署也不能写入空命名空间。
    if (!this.operations.require(permission)) throw new OrganizationAuthorizationError();
  }
}
