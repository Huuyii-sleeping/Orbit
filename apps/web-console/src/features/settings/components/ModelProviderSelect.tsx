import { useState } from "react";
import type { ModelProviderSummary } from "../../../api/model-connections";

/** 搜索框架供应商；搜索不更改当前配置，通用兼容服务始终位于最后。 */
export function ModelProviderSelect({ providers, value, onChange, loading, error, onRetry }: {
  providers: ModelProviderSummary[];
  value: string;
  onChange: (value: string) => void;
  loading: boolean;
  error: string;
  onRetry: () => void;
}) {
  const [query, setQuery] = useState("");
  const current = providers.find((provider) => provider.id === value);
  const search = query.trim().toLowerCase();
  const matches = providers.filter((provider) => provider.id !== "openai-compatible" && `${provider.name} ${provider.id}`.toLowerCase().includes(search));
  const visible = providers.filter((provider) => matches.includes(provider) || provider.id === value || provider.id === "openai-compatible");
  return (
    <div className="field model-provider-select">
      <label htmlFor="connection-provider-search">接入方式</label>
      <input id="connection-provider-search" className="input" type="search" autoFocus placeholder="搜索供应商名称，如 DeepSeek、Anthropic" value={query} disabled={loading || Boolean(error)} onChange={(event) => setQuery(event.target.value)} />
      <label className="sr-only" htmlFor="connection-format">供应商接入方式</label>
      <select id="connection-format" className="input" value={value} disabled={loading || Boolean(error)} aria-describedby="connection-provider-hint" onChange={(event) => onChange(event.target.value)}>
        <option value="">{loading ? "加载供应商目录…" : "请选择接入方式"}</option>
        {value && !current ? <option value={value}>{value}（原配置）</option> : null}
        {visible.map((provider) => <option key={provider.id} value={provider.id} disabled={Boolean(provider.unavailableReason)}>{provider.name}{provider.id !== "openai-compatible" ? ` · ${provider.id}` : ""}{provider.unavailableReason ? "（暂不可用）" : ""}</option>)}
      </select>
      {error ? <div role="alert"><p>供应商目录加载失败：{error}</p><button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>重新加载供应商</button></div> : null}
      {search && !matches.length && !loading && !error ? <p role="status" className="draft-sub">没有匹配的供应商；可清空搜索，或选择其他服务。</p> : null}
      <p id="connection-provider-hint" className="draft-sub">
        {current?.unavailableReason || (value && !current && !loading && !error
          ? "当前框架目录未包含此接入方式，请重新选择；原连接仍保留。"
          : value === "openai-compatible"
            ? "用于未列出的兼容服务或本地模型，请填写其 OpenAI 兼容 API 地址。"
            : current?.requiresBaseUrl
              ? "此供应商需要包含账户或部署信息的完整 API 地址，请按服务提供的地址填写。"
              : "选择服务对应的接入方式，协议由 Mastra 处理。接入支持不代表模型支持工具或严格 JSON Schema。")}
      </p>
    </div>
  );
}
