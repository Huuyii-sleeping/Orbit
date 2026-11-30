/** 展示已保存的接入标识；可选目录由 Runtime 提供，不在 Web 维护供应商列表。 */
export function modelFormatLabel(provider: string) {
  return provider === "openai-compatible" ? "其他服务 · OpenAI 兼容" : provider;
}
