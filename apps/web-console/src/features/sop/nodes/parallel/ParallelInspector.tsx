import { Plus, Trash2 } from "lucide-react";
import type { NodeConfigInspectorProps } from "../types";
import { appendParallelBranch, removeParallelBranch, renameParallelBranch } from "./parallel-config";

/** Parallel 分支、并发和失败策略编辑器。 */
export function ParallelInspector({ node, onChange }: NodeConfigInspectorProps) {
  if (node.kind !== "builtin" || node.type !== "parallel") return null;
  const updateConfig = (config: typeof node.config) => onChange({ ...node, config });
  return (
    <>
      <div className="sop-valid-item">各分支独立执行，全部完成后由聚合节点输出结果。失败分支保留错误，不会取消其他分支；父流程取消会取消活动分支。</div>
      <div className="sop-field-group-title">静态分支</div>
      <div className="sop-branch-editor-list">
        {node.config.branches.map((branch) => (
          <div className="sop-branch-editor" key={branch.id}>
            <div className="sop-branch-editor-head">
              <code>{branch.id}</code>
              <button type="button" aria-label={`删除分支 ${branch.label}`} disabled={node.config.branches.length <= 2} onClick={() => updateConfig(removeParallelBranch(node.config, branch.id))}><Trash2 aria-hidden="true" /></button>
            </div>
            <label className="sop-field"><span>分支名称</span><input value={branch.label} onChange={(event) => updateConfig(renameParallelBranch(node.config, branch.id, event.target.value))} /></label>
          </div>
        ))}
      </div>
      <button type="button" className="btn btn-ghost btn-sm sop-add-config" onClick={() => updateConfig(appendParallelBranch(node.config))}><Plus aria-hidden="true" />添加分支</button>
      <label className="sop-field"><span>最大并发度（1–10）</span><input type="number" min={1} max={10} value={node.config.maxConcurrency} onChange={(event) => updateConfig({ ...node.config, maxConcurrency: Math.min(10, Math.max(1, Number(event.target.value) || 1)) })} /></label>
      <label className="sop-field"><span>失败策略</span><select value={node.config.failurePolicy} onChange={(event) => updateConfig({ ...node.config, failurePolicy: event.target.value as typeof node.config.failurePolicy })}><option value="collect">等待全部分支并收集结果</option><option value="fail-fast" disabled>首次失败即终止（暂未开放）</option></select></label>
      {node.config.failurePolicy === "fail-fast" ? <div className="sop-valid-item warn">此草稿使用尚未开放的 fail-fast 策略，无法发布或试跑。请选择收集结果策略。</div> : null}
    </>
  );
}
