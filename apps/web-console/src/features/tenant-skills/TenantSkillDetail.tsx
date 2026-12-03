import { useEffect, useRef, useState } from "react";
import type { BrowserIdentitySession, OrganizationSkillVersion, OrganizationSkillReferences, OrganizationSkillTransition, OrganizationTextSkillPackage } from "@orbit/runtime-contracts";
import { ApiRequestError } from "../../api/client";
import { skillApi } from "./skills-api";
import { compareSkillFiles } from "./skill-preview";
import { useTenantTask } from "./use-tenant-task";

export const skillStateLabels = { active: "可用", disabled: "已停用", withdrawn: "已撤回", reclaimed: "正文已回收" };
const actionLabels = { disable: "停用", restore: "恢复", withdraw: "撤回", reclaim: "回收正文" };

/** 固定技能的内容、引用与状态；危险操作必须确认，冲突只刷新而不重放。 */
export function TenantSkillDetail({ value, versions, session, onSessionInvalid, onChanged }: {
  value: OrganizationSkillVersion; versions: OrganizationSkillVersion[]; session: BrowserIdentitySession;
  onSessionInvalid: () => void; onChanged: (value?: OrganizationSkillVersion) => void;
}) {
  const { run, busy, error } = useTenantTask(onSessionInvalid);
  const [content, setContent] = useState<OrganizationTextSkillPackage>();
  const [references, setReferences] = useState<OrganizationSkillReferences>();
  const [comparison, setComparison] = useState<OrganizationTextSkillPackage>();
  const [compareTo, setCompareTo] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [conflict, setConflict] = useState("");
  const reads = useRef(0), details = useRef(0);
  useEffect(() => {
    const generation = ++details.current;
    setReferences(undefined);
    void run(async signal => {
      const api = skillApi(session, signal);
      const [refs, text] = await Promise.all([api.references(value.reference), value.state === "reclaimed" ? undefined : api.content(value.reference)]);
      if (!signal.aborted && generation === details.current) { setReferences(refs); setContent(text); }
    });
  }, [value.reference, value.revision, refresh, run]);
  const selectComparison = (reference: string) => {
    const generation = ++reads.current; setCompareTo(reference); setComparison(undefined);
    if (reference) void run(async signal => {
      const text = await skillApi(session, signal).content(reference);
      if (!signal.aborted && generation === reads.current) setComparison(text);
    });
  };
  const transition = (action: OrganizationSkillTransition) => {
    setConflict("");
    if (action === "withdraw" && !window.confirm("撤回后不可恢复；已有绑定的新推理也会被阻止。确认撤回此版本？")) return;
    if (action === "reclaim" && !window.confirm("回收会永久删除此版本正文，保留版本和哈希；同版本不能重传。确认回收？")) return;
    void run(async signal => {
      try {
        const result = await skillApi(session, signal).transition(value, action);
        if (!signal.aborted) { if (result.state === "reclaimed") { setContent(undefined); setComparison(undefined); setCompareTo(""); } onChanged(result); }
      } catch (reason) { if (!signal.aborted && reason instanceof ApiRequestError && reason.status === 409) { setConflict("技能状态已变化，已重新读取；请核对最新状态后再操作。"); onChanged(); } throw reason; }
    }, true);
  };
  const canPublish = value.scope === "organization" && session.permissions.includes("skill.publish");
  const candidates = versions.filter(item => item.reference !== value.reference && item.skillId === value.skillId && item.scope === value.scope && item.state !== "reclaimed");
  const differences = content && comparison ? compareSkillFiles(comparison, content) : [];
  return <section className="tenant-card" aria-label="技能详情">
    <p className="tenant-caption">{value.scope === "public" ? "平台公共技能 · 组织内只读" : "组织私有技能"}</p>
    <h2>{value.name} <small>{value.version}</small></h2>
    <p className="tenant-status">{skillStateLabels[value.state]} · {value.published ? "已发布" : "未发布"} · 修订 {value.revision}</p>
    <dl className="tenant-skill-facts"><dt>固定引用</dt><dd>{value.reference}</dd><dt>SHA-256</dt><dd><code>{value.packageSha256}</code></dd><dt>正文大小</dt><dd>{value.bytes.toLocaleString()} 字节</dd></dl>
    {error || conflict ? <p className="tenant-error" role="alert">{error || conflict}</p> : null}
    <button disabled={busy} onClick={() => { setConflict(""); void run(async signal => { const current = await skillApi(session, signal).get(value.reference); if (!signal.aborted) { onChanged(current); setRefresh(current => current + 1); } }); }}>刷新技能详情</button>
    {canPublish ? <div className="tenant-actions">
      {!value.published && value.state === "active" ? <button className="tenant-primary" disabled={busy} onClick={() => void run(async signal => {
        try { const result = await skillApi(session, signal).publish(value); if (!signal.aborted) onChanged(result); }
        catch (reason) { if (!signal.aborted && reason instanceof ApiRequestError && reason.status === 409) { setConflict("技能状态已变化，已重新读取；请核对最新状态后再操作。"); onChanged(); } throw reason; }
      }, true)}>发布此版本</button> : null}
      {([...(value.state === "active" ? ["disable", "withdraw"] : value.state === "disabled" ? ["restore", "withdraw", "reclaim"] : value.state === "withdrawn" ? ["reclaim"] : [])] as OrganizationSkillTransition[]).map(action =>
        <button key={action} disabled={busy || action === "reclaim" && (!references || !!references.totalProfiles || !!references.totalVersions)} onClick={() => transition(action)}>{actionLabels[action]}</button>)}
    </div> : null}
    <p className="tenant-caption">停用可以恢复，撤回不可恢复。状态变更阻止新使用；历史仍可读取，在途请求允许完成。</p>
    <h3>引用关系</h3>
    {references ? <><p>Agent 草稿 {references.totalProfiles} 个 · 历史发布版本 {references.totalVersions} 个</p>
      {!!(references.totalProfiles || references.totalVersions) && <details><summary>查看引用（各最多 100 条）</summary>
        {references.profiles.map(item => <p key={item.id}>草稿 {item.id} · 修订 {item.revision}</p>)}
        {references.versions.map(item => <p key={item.id}>Agent {item.agentProfileId} · 发布 v{item.version}</p>)}
      </details>}</> : <p role="status">正在读取引用…</p>}
    <h3>文本预览</h3>
    {value.state === "reclaimed" ? <p>正文已回收，版本身份与哈希保留。</p> : content ? content.files.map(file => <details key={file.path} open={file.path === "SKILL.md"}><summary>{file.path}</summary><pre>{file.content}</pre></details>) : <p role="status">正在读取正文…</p>}
    {content && candidates.length ? <div><h3>版本对比</h3><label>对比基准<select aria-label="对比基准" value={compareTo} onChange={event => selectComparison(event.target.value)}>
      <option value="">选择已加载的同技能版本</option>{candidates.map(item => <option key={item.reference} value={item.reference}>{item.version} · {skillStateLabels[item.state]}</option>)}
    </select></label><p className="tenant-caption">从基准版本 → 当前 {value.version}。更多版本可在列表中继续加载。</p>
      {comparison && !differences.length ? <p>两个版本的文本一致。</p> : null}
      {differences.map(file => <details key={file.path} open><summary>{file.kind} · {file.path}</summary>
        <div className="tenant-skill-diff"><div><h4>基准</h4><pre>{file.before ?? "（不存在）"}</pre></div><div><h4>当前</h4><pre>{file.after ?? "（不存在）"}</pre></div></div>
      </details>)}
    </div> : null}
  </section>;
}
