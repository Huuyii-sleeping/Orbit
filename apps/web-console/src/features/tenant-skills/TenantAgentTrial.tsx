import { useRef, useState } from "react";
import type { AgentVersion } from "@orbit/workflow-core";
import type { BrowserIdentitySession, OrganizationSession, OrganizationChatRun, OrganizationChatCommand } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "../../api/client";
import { useTenantTask } from "./use-tenant-task";

/** 用个人私有会话验证已发布绑定；重试沿用幂等键，离开页面只中止查询。 */
export function TenantAgentTrial({ version, session, onSessionInvalid }: { version: AgentVersion; session: BrowserIdentitySession; onSessionInvalid: () => void }) {
  const { run, busy, error } = useTenantTask(onSessionInvalid);
  const [conversation, setConversation] = useState<OrganizationSession>();
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<OrganizationChatRun>();
  const [notice, setNotice] = useState("");
  const command = useRef<OrganizationChatCommand>();
  const call = async <T,>(signal: AbortSignal, suffix: string, method?: string, body?: unknown) => (await requestJson<{ data: T }>(`/api/organization-sessions${suffix}`, { ...(method ? jsonRequest(method, body) : {}), signal }, session)).data;
  const send = () => void run(async signal => {
    setNotice("");
    let current = conversation;
    if (!current) {
      current = await call<OrganizationSession>(signal, "", "POST", { title: `${version.name} · 技能验证`, agentProfileId: version.agentProfileId, agentVersionId: version.id });
      if (signal.aborted) return; setConversation(current);
    }
    command.current ??= { idempotencyKey: crypto.randomUUID(), message: message.trim() };
    let status = await call<OrganizationChatRun>(signal, `/${current.id}/messages`, "POST", command.current);
    if (signal.aborted) return; setResult(status);
    const deadline = Date.now() + 90_000;
    while (["running", "committing"].includes(status.status) && !signal.aborted) {
      if (Date.now() > deadline) { setNotice("运行仍未确认结束，可使用相同请求继续查询，或取消运行。"); return; }
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
        const timer = setTimeout(done, 750); signal.addEventListener("abort", done, { once: true });
      });
      if (signal.aborted) return;
      status = await call<OrganizationChatRun>(signal, `/${current.id}/runs/${status.id}`);
      if (!signal.aborted) setResult(status);
    }
    if (!signal.aborted) { command.current = undefined; setMessage(""); }
  }, true);
  const active = result && ["running", "committing"].includes(result.status);
  return <section className="tenant-card"><h2>验证发布 v{version.version}</h2><p className="tenant-caption">创建个人私有会话，使用此发布版本的固定模型和技能。发送会消耗组织模型额度。离开页面不会自动取消已提交的运行。</p>
    {error ? <p className="tenant-error" role="alert">{error} 请求结果未知时，继续查询会沿用原请求，避免重复调用。</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
    <label>验证消息<textarea rows={3} value={message} disabled={busy || !!command.current} maxLength={2000} onChange={event => setMessage(event.target.value)} /></label>
    <div className="tenant-actions"><button disabled={busy || !message.trim()} onClick={send}>{command.current ? "继续查询原请求" : "发送验证消息"}</button>
      {active && conversation ? <button onClick={() => void run(async signal => {
        const cancelled = await call<OrganizationChatRun>(signal, `/${conversation.id}/runs/${result.id}/cancel`, "POST", {});
        if (!signal.aborted) setResult(cancelled);
      })}>取消验证运行</button> : null}
      {conversation && !busy && !active ? <button onClick={() => void run(async signal => {
        await call(signal, `/${conversation.id}`, "DELETE", { expectedRevision: conversation.revision });
        if (!signal.aborted) { setConversation(undefined); setResult(undefined); command.current = undefined; setMessage(""); setNotice("验证会话已删除，Memory 将按保留策略清理。"); }
      }, true)}>删除验证会话</button> : null}
    </div>
    {result ? <div aria-live="polite"><p>运行状态：{result.status}</p>{result.text ? <pre>{result.text}</pre> : null}{result.error ? <p className="tenant-error">验证运行未成功：{result.error.code}</p> : null}</div> : null}
  </section>;
}
