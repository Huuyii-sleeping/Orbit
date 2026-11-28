import { useMemo, useState } from "react";
import { Pencil, Plus, RefreshCw, Trash2, Workflow } from "lucide-react";
import type { SopDraft, SopNodeType } from "../lib/sop-types";
import { SOP_TYPE_META } from "../lib/sop-catalog";
import type { WorkflowDraftValidation } from "@orbit/workflow-core";

function timeLabel(value: number): string {
  if (!value) return "未知";
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function nodeTypeCount(draft: SopDraft, ...types: SopNodeType[]): number {
  return draft.nodes.filter((node) => types.some((type) => node.type === type)).length;
}

export function SopList({
  drafts,
  validations = [],
  validationState = "loading",
  validationMessage = "",
  onRefreshValidation,
  query,
  onEdit,
  onNew,
  onDelete,
}: {
  drafts: SopDraft[];
  validations?: WorkflowDraftValidation[];
  validationState?: "loading" | "ready" | "error";
  validationMessage?: string;
  onRefreshValidation?: () => void;
  query: string;
  onEdit: (draft: SopDraft) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
}) {
  const [filter, setFilter] = useState<string>("all");

  const keyword = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    return drafts.filter((draft) => {
      const haystack = `${draft.name} ${draft.summary}`.toLowerCase();
      if (keyword && !haystack.includes(keyword)) return false;
      if (filter === "ai" && nodeTypeCount(draft, "llm", "agent") === 0) return false;
      if (filter === "condition" && nodeTypeCount(draft, "condition") === 0) return false;
      if (filter === "empty" && draft.nodes.length === 0) return false;
      return true;
    });
  }, [drafts, keyword, filter]);

  const filterItems = [
    { key: "all", label: "全部", count: drafts.length },
    { key: "ai", label: "含 AI 节点", count: drafts.filter((d) => nodeTypeCount(d, "llm", "agent") > 0).length },
    { key: "condition", label: "含条件分支", count: drafts.filter((d) => nodeTypeCount(d, "condition") > 0).length },
    { key: "empty", label: "空白草稿", count: drafts.filter((d) => d.nodes.length === 0).length },
  ];

  return (
    <>
      <div className="section-head">
        <h1 className="h2">工作流 <span className="heading-count">{drafts.length}</span></h1>
        <p className="sub">编排流程、测试节点，管理发布版本。</p>
      </div>

      <div className="hub">
        <div className="hub-toolbar">
          <div className="hub-filter-group">
            <span className="hub-filter-label">筛选</span>
            <div className="hub-filter-pills">
              {filterItems.map((item) => (
                <button
                  key={item.key}
                  aria-pressed={filter === item.key}
                  type="button"
                  className={`hub-pill ${filter === item.key ? "on" : ""}`}
                  onClick={() => setFilter(item.key)}
                >
                  {item.label}
                  <span className="c">{item.count}</span>
                </button>
              ))}
            </div>
          </div>
          <div style={{ flex: 1 }} />
          {onRefreshValidation ? <button type="button" className="btn btn-ghost btn-sm" aria-label="刷新流程校验" onClick={onRefreshValidation} disabled={validationState === "loading"}><RefreshCw aria-hidden="true" />刷新校验</button> : null}
          <button type="button" className="btn btn-primary btn-sm" onClick={onNew}>
            <Plus aria-hidden="true" /> 新建流程
          </button>
        </div>

        {validationState === "error" ? <div className="sop-list-status" role="alert">流程校验失败：{validationMessage || "请重试。"}</div> : null}
        <div className="skill-grid">
          {filtered.length === 0 ? (
            <div className="skill-empty">
              没有匹配的流程{keyword ? `（关键词“${query}”）` : ""}
            </div>
          ) : (
            filtered.map((draft) => {
              const validation = validationState === "ready" ? validations.find((item) => item.workflowId === draft.id && item.revision === draft.revision)?.result : undefined;
              const label = validationState === "error" ? "校验失败" : validationState === "loading" ? "校验中" : !validation ? "待校验" : validation.ok ? "校验通过" : "待完善";
              const statusTitle = validation ? validation.ok ? "发布前校验通过，模型和工具的实际可用性请通过试跑确认。" : validation.errors.join("；") : validationMessage || "正在读取当前草稿的服务端校验。";
              return (
                <article key={draft.id} className="skill">
                  <div className="skill-top">
                    <span
                      className="icon-box skill-icon"
                      aria-hidden="true"
                    >
                      <Workflow width={18} height={18} />
                    </span>
                    <div>
                      <div className="skill-name">{draft.name}</div>
                      <div className="skill-ver">{draft.nodes.length} 个节点 · {draft.edges.length} 条连线</div>
                    </div>
                    <span style={{ marginLeft: "auto" }}>
                      <span className={`pill ${validation?.ok ? "green" : "amber"}`} title={statusTitle}><span className="d" />{label}</span>
                    </span>
                  </div>

                  <div className="skill-meta">
                    <span className="chip">
                      {SOP_TYPE_META.start.label} → {SOP_TYPE_META.end.label}
                    </span>
                    {nodeTypeCount(draft, "llm", "agent") > 0 ? <span className="chip">{nodeTypeCount(draft, "llm", "agent")} AI</span> : null}
                    {nodeTypeCount(draft, "condition") > 0 ? <span className="chip">{nodeTypeCount(draft, "condition")} 分支</span> : null}
                  </div>

                  <div className="skill-desc">{draft.summary || "（暂无描述）"}</div>

                  <div className="skill-foot">
                    <span>更新 {timeLabel(draft.updatedAt)}</span>
                    <span className="sp" />
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => onDelete(draft.id)}>
                      <Trash2 aria-hidden="true" /> 删除
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => onEdit(draft)}>
                      <Pencil aria-hidden="true" /> 编辑
                    </button>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>
    </>
  );
}
