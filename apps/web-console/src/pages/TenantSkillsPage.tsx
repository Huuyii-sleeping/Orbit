import { useEffect, useRef, useState } from "react";
import type { BrowserIdentitySession, OrganizationSkillVersion, OrganizationTextSkillPackage } from "@orbit/runtime-contracts";
import { skillApi } from "../features/tenant-skills/skills-api";
import { parseSkillPreview } from "../features/tenant-skills/skill-preview";
import { TenantSkillDetail, skillStateLabels } from "../features/tenant-skills/TenantSkillDetail";
import { useTenantTask } from "../features/tenant-skills/use-tenant-task";

/** SaaS 说明型技能控制台，不读取本机 Skill Hub 或安装目录。 */
export function TenantSkillsPage({ session, onSessionInvalid }: { session: BrowserIdentitySession; onSessionInvalid: () => void }) {
  const { run, busy, error, setError } = useTenantTask(onSessionInvalid);
  const [scope, setScope] = useState<"organization" | "public">("organization");
  const [items, setItems] = useState<OrganizationSkillVersion[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<OrganizationTextSkillPackage>();
  const [fileName, setFileName] = useState("");
  const reads = useRef(0), files = useRef(0), fileInput = useRef<HTMLInputElement>(null);
  const canRead = session.permissions.includes("skill.read");
  const reload = (append = false) => {
    const generation = ++reads.current; setLoading(true);
    void run(async signal => {
      try {
        const page = await skillApi(session, signal).list(scope, append ? cursor : "");
        if (signal.aborted || generation !== reads.current) return;
        setItems(current => append ? [...current, ...page.items.filter(item => !current.some(old => old.reference === item.reference))] : page.items);
        setCursor(page.nextCursor);
        if (!append) setSelected(current => page.items.some(item => item.reference === current) ? current : page.items[0]?.reference ?? "");
      } finally { if (!signal.aborted && generation === reads.current) setLoading(false); }
    });
  };
  useEffect(() => { setItems([]); setCursor(undefined); setSelected(""); if (canRead) reload(); return () => { reads.current++; files.current++; }; }, [scope, canRead]);
  const chooseFile = async (file?: File) => {
    const generation = ++files.current; setPreview(undefined); setFileName(""); setError("");
    if (!file) return;
    try {
      if (file.size > 65_536) throw new Error("技能包 JSON 不能超过 64 KiB。");
      const text = await file.text(); const value = parseSkillPreview(text);
      if (generation === files.current) { setPreview(value); setFileName(file.name); }
    } catch (reason) { if (generation === files.current) setError(reason instanceof Error ? reason.message : "无法读取文件。"); }
  };
  const changed = (value?: OrganizationSkillVersion) => {
    if (value) setItems(current => current.map(item => item.reference === value.reference ? value : item));
    else void run(async signal => {
      const latest = await skillApi(session, signal).get(selected);
      if (!signal.aborted) setItems(current => current.map(item => item.reference === latest.reference ? latest : item));
    });
  };
  if (!canRead) return <main className="tenant-entry"><h1>尚无技能访问权限</h1><p>请由组织管理员分配技能角色。</p></main>;
  const value = items.find(item => item.reference === selected);
  return <main className="tenant-layout">
    <aside aria-label="技能版本列表"><h1>技能管理</h1>
      <label>技能来源<select aria-label="技能来源" disabled={busy} value={scope} onChange={event => { files.current++; setPreview(undefined); setFileName(""); setScope(event.target.value as typeof scope); }}><option value="organization">组织私有</option><option value="public">平台公共</option></select></label>
      <button disabled={loading || busy} onClick={() => reload()}>刷新技能列表</button>
      {loading ? <p role="status">正在读取技能…</p> : !items.length ? <p>此目录暂无技能。</p> : null}
      {items.map(item => <button key={item.reference} aria-pressed={item.reference === selected} onClick={() => setSelected(item.reference)}><strong>{item.name}</strong><span className="tenant-skill-row">{item.version} · {skillStateLabels[item.state]} · {item.published ? "已发布" : "未发布"}</span></button>)}
      {cursor ? <button disabled={loading || busy} onClick={() => reload(true)}>加载更多技能</button> : null}
    </aside>
    <div>{error ? <p className="tenant-error" role="alert">{error}</p> : null}
      {scope === "organization" && session.permissions.includes("skill.edit") ? <section className="tenant-card" aria-label="上传技能包"><h2>上传新版本</h2>
        <p className="tenant-caption">选择包含 files 数组的 JSON 包，最多 64 KiB。只接收说明文本，上传后仍需发布。</p>
        <label>技能包 JSON<input ref={fileInput} disabled={busy} type="file" accept=".json,application/json" onChange={event => void chooseFile(event.target.files?.[0])} /></label>
        {preview ? <><p>{fileName} · {preview.files.length} 个文件</p>{preview.files.map((file, index) => <details key={index}><summary>{file.path}</summary><pre>{file.content}</pre></details>)}
          <button className="tenant-primary" disabled={busy} onClick={() => void run(async signal => {
            const result = await skillApi(session, signal).upload(preview);
            if (!signal.aborted) {
              reads.current++; setLoading(false); setItems(current => [result, ...current.filter(item => item.reference !== result.reference)]); setSelected(result.reference);
              files.current++; setPreview(undefined); setFileName(""); if (fileInput.current) fileInput.current.value = "";
            }
          }, true)}>上传已预览的版本</button></> : null}
      </section> : null}
      {value ? <TenantSkillDetail key={value.reference} value={value} versions={items} session={session} onSessionInvalid={onSessionInvalid} onChanged={changed} /> : <section className="tenant-card"><h2>选择一个技能版本</h2><p>查看正文、比较版本并管理生命周期。</p></section>}
    </div>
  </main>;
}
