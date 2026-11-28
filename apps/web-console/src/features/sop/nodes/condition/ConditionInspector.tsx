import { Plus, Trash2, ArrowUp, ArrowDown } from "lucide-react";
import { builtinNodeRegistry, resolveConditionMode, type ConditionNodeConfig } from "@orbit/workflow-core";
import type { NodeConfigInspectorProps } from "../types";
import { TypedValueOrVariableInput } from "../shared/TypedValueOrVariableInput";

/** 条件分支：显式变量绑定、是/否判断或按顺序首次命中的多路规则。 */
export function ConditionInspector({ node, onChange, availableVariables }: NodeConfigInspectorProps) {
  if (node.kind !== "builtin" || node.type !== "condition") return null;
  const config = node.config;
  const bindings = config.inputBindings ?? {};
  const mode = resolveConditionMode(config);
  const update = (next: ConditionNodeConfig) => onChange({ ...node, config: next, ports: builtinNodeRegistry.get("condition")!.createPorts(next) });
  const moveCase = (index: number, offset: number) => {
    const cases = [...config.cases];
    [cases[index], cases[index + offset]] = [cases[index + offset]!, cases[index]!];
    update({ ...config, cases });
  };
  return <>
    <div className="sop-field-group-title">判断方式</div>
    <label className="sop-field"><span>分支模式</span><select value={mode} onChange={(event) => {
      const nextMode = event.target.value as "boolean" | "cases";
      const cases = nextMode === "boolean" ? builtinNodeRegistry.get("condition")!.createDefaultConfig().cases
        : config.cases.map((item) => ({ ...item, expression: item.id === "true" ? config.expression : `!(${config.expression})` }));
      update({ ...config, mode: nextMode, cases });
    }}><option value="boolean">是 / 否判断</option><option value="cases">多路规则（首次命中）</option></select></label>
    <div className="sop-valid-item">{mode === "boolean" ? "主表达式为真走“是”，为假走“否”，只执行其中一条。" : "从上到下判断，只执行首个命中分支。最后一条可填 true 作为兜底；没有命中会明确失败。"} 切换模式可能改变端口，请检查连线。</div>

    <div className="sop-reference-heading"><div className="sop-field-group-title">表达式变量</div><button type="button" aria-label="新增条件变量" onClick={() => {
      let index = 1;
      while (`field${index}` in bindings) index++;
      update({ ...config, inputBindings: { ...bindings, [`field${index}`]: { kind: "literal", value: "" } } });
    }}><Plus aria-hidden="true" /></button></div>
    <div className="sop-valid-item">绑定后可直接使用变量名，例如 approved === true、amount &gt; 100。未绑定时 value 表示连线传入的数据，input 表示全部输入。</div>
    {Object.entries(bindings).map(([name, value]) => <div className="sop-agent-binding-card" key={name}>
      <div className="sop-agent-binding-name"><input aria-label="条件变量名" defaultValue={name} onBlur={(event) => {
        const next = event.target.value.trim();
        if (!/^[A-Za-z_$][\w$]*$/.test(next) || (next !== name && next in bindings)) { event.target.value = name; return; }
        update({ ...config, inputBindings: Object.fromEntries(Object.entries(bindings).map(([key, item]) => [key === name ? next : key, item])) });
      }} /><button type="button" aria-label={`删除条件变量 ${name}`} onClick={() => update({ ...config, inputBindings: Object.fromEntries(Object.entries(bindings).filter(([key]) => key !== name)) })}><Trash2 aria-hidden="true" /></button></div>
      <TypedValueOrVariableInput label="变量值" value={value} dataType="any" variables={availableVariables} onChange={(next) => update({ ...config, inputBindings: { ...bindings, [name]: next } })} />
    </div>)}
    {mode === "boolean" ? <label className="sop-field"><span>判断表达式</span><input value={config.expression} placeholder="approved === true" onChange={(event) => update({ ...config, expression: event.target.value })} /></label> : null}

    <div className="sop-field-group-title">分支与出口</div>
    {config.cases.map((item, index) => <div className="sop-branch-editor" key={item.id}>
      <div className="sop-branch-editor-head"><code>{item.id}</code>{mode === "cases" ? <>
        <button type="button" aria-label={`上移分支 ${item.label}`} disabled={index === 0} onClick={() => moveCase(index, -1)}><ArrowUp aria-hidden="true" /></button>
        <button type="button" aria-label={`下移分支 ${item.label}`} disabled={index === config.cases.length - 1} onClick={() => moveCase(index, 1)}><ArrowDown aria-hidden="true" /></button>
        <button type="button" aria-label={`删除条件分支 ${item.label}`} disabled={config.cases.length <= 1} onClick={() => update({ ...config, cases: config.cases.filter((candidate) => candidate.id !== item.id) })}><Trash2 aria-hidden="true" /></button>
      </> : null}</div>
      <label className="sop-field"><span>出口名称</span><input value={item.label} onChange={(event) => update({ ...config, cases: config.cases.map((candidate) => candidate.id === item.id ? { ...candidate, label: event.target.value } : candidate) })} /></label>
      {mode === "cases" ? <label className="sop-field"><span>匹配表达式</span><input value={item.expression} placeholder="amount > 100" onChange={(event) => update({ ...config, cases: config.cases.map((candidate) => candidate.id === item.id ? { ...candidate, expression: event.target.value } : candidate) })} /></label> : null}
    </div>)}
    {mode === "cases" ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => update({ ...config, cases: [...config.cases, { id: `case-${crypto.randomUUID()}`, label: `分支 ${config.cases.length + 1}`, expression: "" }] })}><Plus aria-hidden="true" />添加条件分支</button> : null}
  </>;
}
