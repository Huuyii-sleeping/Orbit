import { useEffect, useRef, useState } from "react";
import type { BrowserIdentitySession, OrganizationAgentProfile, OrganizationAgentInput } from "@orbit/runtime-contracts";
import type { AgentVersion } from "@orbit/workflow-core";
import { ApiRequestError } from "../api/client";
import { organizationAgentApi } from "../features/tenant-skills/agents-api";
import { TenantAgentTrial } from "../features/tenant-skills/TenantAgentTrial";
import { TenantAgentEditor } from "../features/tenant-skills/TenantAgentEditor";
import { useTenantTask } from "../features/tenant-skills/use-tenant-task";

function PublishedBindings({ value, session, onSessionInvalid, refresh }: { value: OrganizationAgentProfile; session: BrowserIdentitySession; onSessionInvalid: () => void; refresh: number }) {
  const { run, error } = useTenantTask(onSessionInvalid);
  const [versions, setVersions] = useState<AgentVersion[]>([]);
  const [trial, setTrial] = useState("");
  useEffect(() => { void run(async signal => { const result = await organizationAgentApi(session, signal).versions(value.id); if (!signal.aborted) setVersions(result); }); }, [value.id, refresh]);
  return <section className="tenant-card"><h2>历史发布绑定</h2><p className="tenant-caption">草稿与已发布版本分别记录。新技能版本需要重新选择、保存并发布。</p>
    {error ? <p className="tenant-error" role="alert">{error}</p> : null}
    {!versions.length ? <p>此 Agent 尚无发布版本。</p> : null}
    {versions.map(version => <details key={version.id} open={version === versions[0]}><summary>发布 v{version.version} · {new Date(version.createdAt).toLocaleString()}</summary>
      <p>模型 {version.modelId}</p>{version.skillPolicy.bindings.length ? version.skillPolicy.bindings.map(binding => <div className="tenant-skill-binding" key={binding.skillId}><p>{binding.skillId} · {binding.version}</p><code>{binding.packageSha256}</code></div>) : <p>未绑定技能。</p>}
    </details>)}
    {versions.length && session.permissions.includes("session.create") && session.permissions.includes("session.send") ? <>
      <label>验证发布版本<select aria-label="验证发布版本" value={trial} onChange={event => setTrial(event.target.value)}><option value="">选择版本后验证</option>{versions.map(version => <option key={version.id} value={version.id}>v{version.version}</option>)}</select></label>
      {versions.find(version => version.id === trial) ? <TenantAgentTrial key={trial} version={versions.find(version => version.id === trial)!} session={session} onSessionInvalid={onSessionInvalid} /> : null}
    </> : null}
  </section>;
}

/** Agent 管理沿用组织权限；发布者读取已有绑定，不请求无权限的模型目录。 */
export function TenantAgentsPage({ session, onSessionInvalid }: { session: BrowserIdentitySession; onSessionInvalid: () => void }) {
  const { run, busy, error } = useTenantTask(onSessionInvalid);
  const [items, setItems] = useState<OrganizationAgentProfile[]>([]);
  const [selected, setSelected] = useState("");
  const [refresh, setRefresh] = useState(0);
  const reads = useRef(0);
  const canRead = session.permissions.includes("agent.read"), canEdit = session.permissions.includes("agent.edit");
  const reload = () => { const generation = ++reads.current; void run(async signal => {
    const result = await organizationAgentApi(session, signal).list();
    if (!signal.aborted && generation === reads.current) { setItems(result); setSelected(current => result.some(item => item.id === current) ? current : result[0]?.id ?? ""); setRefresh(current => current + 1); }
  }); };
  useEffect(() => { if (canRead) reload(); return () => { reads.current++; }; }, []);
  const value = items.find(item => item.id === selected);
  const save = (input: OrganizationAgentInput) => void run(async signal => {
    reads.current++;
    try {
      const result = await organizationAgentApi(session, signal).save(input, value?.id);
      if (!signal.aborted) { setItems(current => [result, ...current.filter(item => item.id !== result.id)]); setSelected(result.id); }
    } catch (reason) { if (!signal.aborted && reason instanceof ApiRequestError && reason.status === 409) reload(); throw reason; }
  }, true);
  if (!canRead) return <main className="tenant-entry"><h1>尚无 Agent 访问权限</h1><p>请由组织管理员分配角色。</p></main>;
  return <main className="tenant-layout"><aside aria-label="组织 Agent 列表"><h1>Agent 配置</h1><button disabled={busy} onClick={reload}>刷新 Agent 列表</button>
    {canEdit ? <button disabled={busy} onClick={() => { reads.current++; setSelected(""); }}>新建 Agent</button> : null}
    {items.map(item => <button key={item.id} disabled={busy} aria-pressed={item.id === selected} onClick={() => { reads.current++; setSelected(item.id); }}>{item.name}<span className="tenant-skill-row">草稿修订 {item.revision} · {item.skills.length} 个技能</span></button>)}
    {!items.length ? <p>当前组织暂无 Agent。</p> : null}</aside>
    <div>{error ? <p className="tenant-error" role="alert">{error}</p> : null}
      {canEdit && session.permissions.includes("model.read") ? <TenantAgentEditor key={`${selected}:${value?.revision ?? 0}`} value={value} session={session} onSessionInvalid={onSessionInvalid} onSave={save} disabled={busy} />
        : value ? <section className="tenant-card"><h2>{value.name}</h2><pre>{value.systemPrompt}</pre><h3>当前草稿技能</h3>{value.skills.map(binding => <p key={binding.skillId}>{binding.skillId} · {binding.version}<br /><code>{binding.packageSha256}</code></p>)}</section> : null}
      {value && session.permissions.includes("agent.publish") ? <section className="tenant-card"><p>发布当前草稿修订 {value.revision}，固定模型和技能绑定。</p><button className="tenant-primary" disabled={busy} onClick={() => void run(async signal => {
        try { await organizationAgentApi(session, signal).publish(value); if (!signal.aborted) setRefresh(current => current + 1); }
        catch (reason) { if (!signal.aborted && reason instanceof ApiRequestError && reason.status === 409) reload(); throw reason; }
      }, true)}>发布 Agent 版本</button></section> : null}
      {value ? <PublishedBindings key={value.id} value={value} session={session} onSessionInvalid={onSessionInvalid} refresh={refresh} /> : null}
    </div>
  </main>;
}
