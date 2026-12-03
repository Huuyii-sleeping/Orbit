import { OpenBaoModelClient, type OpenBaoModelOptions } from "@orbit/service-auth/openbao";
import type { OrganizationModelCredential } from "@orbit/runtime-contracts";

/** 执行端独立凭据入口；不通过 BFF 传输密钥，不加载本机配置或环境模型凭据。 */
export class OrganizationModelKeyReader {
  private readonly client: OpenBaoModelClient;
  constructor(options: OpenBaoModelOptions, fetchImpl?: typeof fetch, env = process.env) {
    this.client = new OpenBaoModelClient(options, fetchImpl, env);
  }

  /** 仅供已完成组织连接授权的执行代码调用，每次都读取固定 KV v2 版本并检查可用状态。 */
  read(reference: OrganizationModelCredential, signal?: AbortSignal): Promise<string> {
    return this.client.readApiKey(reference, signal);
  }
}
