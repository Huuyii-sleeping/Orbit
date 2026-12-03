import { useEffect, useRef, useState } from "react";
import type { BrowserIdentitySession, OrganizationAgentProfile, OrganizationAgentInput, OrganizationModelConnection, OrganizationSkillVersion } from "@orbit/runtime-contracts";
import { skillApi } from "./skills-api";
import { organizationAgentApi } from "./agents-api";
import { useTenantTask } from "./use-tenant-task";

/** 只编辑无工具草稿，已绑定引用即使不在当前分页仍保留，不能被目录静默替换。 */
export function TenantAgentEditor({ value, session, onSessionInvalid, onSave, disabled }: {
  value?: OrganizationAgentProfile; session: BrowserIdentitySession; onSessionInvalid: () => void;
  onSave: (input: OrganizationAgentInput) => void; disabled: boolean;
}) {
  const { run, error } = useTenantTask(onSessionInvalid);
  const [name, setName] = useState(value?.name ?? "");
  const [instructions, setInstructions] = useState(value?.systemPrompt ?? "");
  const [modelReference, setModelReference] = useState(value?.configuration?.modelId ?? "");
  const [models, setModels] = useState<OrganizationModelConnection[]>([]);
  const [modelCursor, setModelCursor] = useState<string>();
  const [skills, setSkills] = useState<OrganizationSkillVersion[]>([]);
  const [scope, setScope] = useState<"organization" | "public">("organization");
  const [skillCursor, setSkillCursor] = useState<string>();
  const skillReads = useRef(0);
  const [loadingSkills, setLoadingSkills] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const modelReads = useRef(0);
  const [bindings, setBindings] = useState(value?.skills.map(item => item.skillId) ?? []);
  const loadModels = (cursor = "") => {
    const generation = ++modelReads.current; setLoadingModels(true);
    void run(async signal => {
      try {
        const page = await organizationAgentApi(session, signal).models(cursor);
        if (!signal.aborted && generation === modelReads.current) { setModels(current => cursor ? [...current, ...page.connections] : page.connections); setModelCursor(page.nextCursor); }
      } finally { if (!signal.aborted && generation === modelReads.current) setLoadingModels(false); }
    });
  };
  const loadSkills = (cursor = "") => {
    const generation = ++skillReads.current; setLoadingSkills(true);
    void run(async signal => {
      try {
        const page = await skillApi(session, signal).list(scope, cursor);
        if (!signal.aborted && generation === skillReads.current) { setSkills(current => cursor ? [...current, ...page.items] : page.items); setSkillCursor(page.nextCursor); }
      } finally { if (!signal.aborted && generation === skillReads.current) setLoadingSkills(false); }
    });
  };
  useEffect(() => { if (session.permissions.includes("model.read")) loadModels(); }, []);
  useEffect(() => { setSkills([]); setSkillCursor(undefined); loadSkills(); return () => { skillReads.current++; }; }, [scope]);
  return <form className="tenant-card" onSubmit={event => { event.preventDefault(); onSave({ name, instructions, modelReference, skillReferences: bindings, ...(value ? { expectedRevision: value.revision } : {}) }); }}>
    <h2>{value ? "编辑 Agent 草稿" : "新建 Agent"}</h2>
    {error ? <p className="tenant-error" role="alert">{error}</p> : null}
    <button type="button" disabled={disabled || loadingSkills || loadingModels} onClick={() => { loadModels(); loadSkills(); }}>刷新可选连接与技能</button>
    <fieldset disabled={disabled || loadingSkills || loadingModels}>
      <label>Agent 名称<input required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
      <label>Agent 职责<textarea required maxLength={2000} rows={4} value={instructions} onChange={event => setInstructions(event.target.value)} /></label>
      <label>模型连接<select aria-label="模型连接" required value={modelReference} onChange={event => setModelReference(event.target.value)}><option value="">选择组织已配置的连接</option>
        {modelReference && !models.some(item => item.reference === modelReference) ? <option value={modelReference}>当前固定引用 · {modelReference}</option> : null}
        {models.map(item => <option key={item.reference} value={item.reference}>{item.name} · 修订 {item.revision}</option>)}
      </select></label>
      {modelCursor ? <button type="button" onClick={() => loadModels(modelCursor)}>加载更多模型连接</button> : null}
      {!models.length ? <p className="tenant-caption">需要管理员先配置组织模型连接。此处不接收 API Key。</p> : null}
      <h3>草稿技能绑定 · {bindings.length}/4</h3>
      {bindings.map(reference => <div key={reference} className="tenant-skill-binding"><code>{reference}</code><button type="button" onClick={() => setBindings(current => current.filter(item => item !== reference))}>移除此绑定</button></div>)}
      <label>绑定技能来源<select aria-label="绑定技能来源" value={scope} onChange={event => setScope(event.target.value as typeof scope)}><option value="organization">组织私有</option><option value="public">平台公共</option></select></label>
      <div className="tenant-skill-options">{skills.filter(item => item.state === "active" && item.published).map(item => <label key={item.reference}><input type="checkbox" checked={bindings.includes(item.reference)} disabled={!bindings.includes(item.reference) && bindings.length >= 4}
        onChange={event => setBindings(current => event.target.checked ? [...current, item.reference] : current.filter(reference => reference !== item.reference))} /><span>{item.name} · {item.version}<small>{item.packageSha256}</small></span></label>)}</div>
      {!skills.some(item => item.state === "active" && item.published) ? <p>当前已加载目录没有可绑定的已发布技能。</p> : null}
      {skillCursor ? <button type="button" onClick={() => loadSkills(skillCursor)}>加载更多可选技能</button> : null}
      <p className="tenant-caption">保存后固定技能版本与哈希。修改草稿不会改变已有发布版本或会话。</p>
      <button className="tenant-primary" type="submit" disabled={!modelReference}>保存 Agent 草稿</button>
    </fieldset>
  </form>;
}
