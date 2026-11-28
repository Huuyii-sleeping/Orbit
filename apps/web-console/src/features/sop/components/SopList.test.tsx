import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SopList } from "./SopList";
import { appendSopNode, createSopDraft } from "../lib/sop-store";

const state = vi.hoisted(() => ({ filter: "all" }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: () => [state.filter, vi.fn()],
}));

const drafts = [
  appendSopNode(createSopDraft("Agent 流程"), "agent", { x: 0, y: 200 }),
  appendSopNode(createSopDraft("LLM 流程"), "llm", { x: 0, y: 200 }),
  createSopDraft("普通流程"),
];

function render() {
  return renderToStaticMarkup(<SopList drafts={drafts} query="" onEdit={vi.fn()} onNew={vi.fn()} onDelete={vi.fn()} />);
}

beforeEach(() => { state.filter = "all"; });

describe("工作流 AI 节点筛选", () => {
  it("统计 Agent 和 LLM 流程，并在卡片上显示 AI 节点数量", () => {
    const html = render();
    expect(html).toContain('含 AI 节点<span class="c">2</span>');
    expect(html.match(/class="chip">1 AI/g)).toHaveLength(2);
  });

  it("筛选时同时保留 Agent 和 LLM 流程", () => {
    state.filter = "ai";
    const html = render();
    expect(html).toContain("Agent 流程");
    expect(html).toContain("LLM 流程");
    expect(html).not.toContain("普通流程");
  });
});

describe("服务端流程校验状态", () => {
  const draft = drafts[0]!;
  const valid = { workflowId: draft.id, revision: draft.revision, result: { ok: true, errors: [], warnings: [], diagnostics: [] } };
  const show = (props: Partial<Parameters<typeof SopList>[0]>) => renderToStaticMarkup(<SopList drafts={[draft]} query="" onEdit={vi.fn()} onNew={vi.fn()} onDelete={vi.fn()} {...props} />);

  it("有效 Agent 流程使用服务端结果，不因本地缺少版本解析器而误报", () => {
    const html = show({ validationState: "ready", validations: [valid] });
    expect(html).toContain("校验通过");
    expect(html).not.toContain("待完善");
  });

  it("真正失效的引用显示阻断原因", () => {
    const html = show({ validationState: "ready", validations: [{ ...valid, result: { ...valid.result, ok: false, errors: ["AgentVersion 已失效"] } }] });
    expect(html).toContain("待完善");
    expect(html).toContain("AgentVersion 已失效");
  });

  it("旧 revision、加载中和接口失败都不展示可运行或待完善结论", () => {
    for (const props of [
      { validationState: "ready" as const, validations: [{ ...valid, revision: draft.revision + 1 }] },
      { validationState: "loading" as const, validations: [valid] },
      { validationState: "error" as const, validations: [valid], validationMessage: "服务不可用" },
    ]) {
      const html = show(props);
      expect(html).not.toContain("校验通过");
      expect(html).not.toContain("待完善");
    }
    expect(show({ validationState: "error", validationMessage: "服务不可用" })).toContain("流程校验失败：服务不可用");
  });
});
