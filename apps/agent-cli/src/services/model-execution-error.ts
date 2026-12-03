/** 租户执行错误只携带固定代码与文案，禁止传播 SDK 请求/响应及底层 cause。 */
export class ModelExecutionError extends Error {
  constructor(readonly code: string = "MODEL_UPSTREAM_ERROR") {
    super({ MODEL_EGRESS_DENIED: "模型网络出口拒绝此地址。", MODEL_CANCELLED: "模型调用已取消。", MODEL_TIMEOUT: "模型调用超时。",
      MODEL_CONTROL_UNAVAILABLE: "模型授权或额度服务不可用。", MODEL_CREDENTIAL_UNAVAILABLE: "组织模型凭据不可用。",
      MODEL_INPUT_LIMIT: "模型输入超过资源上限。", MODEL_RESPONSE_LIMIT: "模型响应超过资源上限。",
      MODEL_USAGE_UNAVAILABLE: "模型用量结算失败，预算仍按预留量保留。", MODEL_DISABLED: "组织模型执行尚未启用。",
    }[code] ?? "模型调用失败或额度不可用。");
    this.name = "ModelExecutionError";
  }
}
