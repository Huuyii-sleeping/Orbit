import { useState } from "react";
import { useModelProviders } from "../hooks/use-model-providers";
import { ModelProviderSelect } from "./ModelProviderSelect";
import {
  createModelConnection,
  updateModelConnection,
  type ModelConnectionSummary,
} from "../../../api/model-connections";

/** 设置页和 Agent 页面复用的连接表单，成功保存后立即清除内存中的密钥输入。 */
export function ModelConnectionForm({
  onSaved,
  onCancel,
  connection,
}: {
  connection?: ModelConnectionSummary;
  onSaved: (connection: ModelConnectionSummary) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(connection?.name ?? "");
  const [provider, setProvider] = useState(connection?.provider ?? "");
  const [modelId, setModelId] = useState(connection?.modelId ?? "");
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const directory = useModelProviders();
  const selected = directory.providers.find((item) => item.id === provider);

  async function save() {
    if (directory.loading || directory.error || !selected || selected.unavailableReason) {
      setError("请先加载供应商目录并选择可用的接入方式。");
      return;
    }
    if (
      !modelId.trim() ||
      (selected.requiresBaseUrl && !baseUrl.trim())
    ) {
      setError("请填写模型 ID 和当前接入方式要求的完整 API 地址。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const input = {
        name: name.trim() || modelId.trim(),
        provider,
        modelId: modelId.trim(),
        baseUrl: baseUrl.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
      };
      const saved = connection
        ? await updateModelConnection(connection.id, { ...input, reference: connection.reference, clearApiKey })
        : await createModelConnection(input);
      setApiKey("");
      onSaved(saved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "模型连接保存失败。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="model-connection-form" aria-label={connection ? "编辑模型配置" : "添加模型配置"}>
      <ModelProviderSelect providers={directory.providers} value={provider} onChange={setProvider} loading={directory.loading} error={directory.error} onRetry={directory.retry} />
      <div className="field">
        <label htmlFor="connection-model">模型 ID</label>
        <input
          id="connection-model"
          className="input"
          value={modelId}
          maxLength={160}
          placeholder="填写服务提供的模型 ID"
          onChange={(e) => setModelId(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="connection-url">
          API 地址{selected?.requiresBaseUrl ? "（必填）" : "（可选）"}
        </label>
        <input
          id="connection-url"
          className="input"
          type="url"
          value={baseUrl}
          placeholder={selected?.requiresBaseUrl ? "填写服务提供的完整 API 地址" : selected?.defaultBaseUrl ? `留空使用 ${selected.defaultBaseUrl}` : "留空使用供应商默认地址"}
          onChange={(e) => setBaseUrl(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="connection-key">API Key</label>
        <input
          id="connection-key"
          className="input"
          type="password"
          autoComplete="new-password"
          value={apiKey}
          disabled={clearApiKey}
          placeholder={
            connection?.hasApiKey ? "已保存密钥；留空保留，填写则替换" : provider === "openai-compatible"
              ? "输入 API Key；无认证本地服务可留空"
              : "输入服务提供的 API Key"
          }
          onChange={(e) => setApiKey(e.target.value)}
        />
        {connection?.hasApiKey ? <label className="model-key-clear"><input type="checkbox" checked={clearApiKey} onChange={(event) => { setClearApiKey(event.target.checked); setApiKey(""); }} />清除已保存的 API Key</label> : null}
        <p className="draft-sub">
          密钥仅保存在本机服务端，不写入 Agent
          或发布版本。保存连接不会调用模型。
        </p>
      </div>
      <div className="field">
        <label htmlFor="connection-name">连接名称（可选）</label>
        <input
          id="connection-name"
          className="input"
          value={name}
          maxLength={80}
          placeholder="留空使用模型 ID"
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      {error ? (
        <p role="alert" className="agent-field-error">
          {error}
        </p>
      ) : null}
      {connection ? <p className="draft-sub">修改会生成新修订。已有 Agent 继续使用原配置，请在 Agent 中选择新修订后保存并试跑。</p> : null}
      <div className="ag-actions">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={saving || directory.loading || Boolean(directory.error) || !selected || Boolean(selected.unavailableReason)}
          data-action="save-connection"
          onClick={save}
        >
          {saving ? "保存中…" : connection ? "保存修改" : "保存配置"}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={saving}
          onClick={onCancel}
        >
          取消
        </button>
      </div>
    </section>
  );
}
