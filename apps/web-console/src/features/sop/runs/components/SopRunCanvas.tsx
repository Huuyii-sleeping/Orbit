import { useEffect } from "react";
import { ReactFlowProvider, useReactFlow } from "@xyflow/react";
import type { WorkflowDraft, WorkflowNode, WorkflowRunSnapshot } from "@orbit/workflow-core";
import type { ThemeMode } from "../../../settings/lib/theme";
import { useSopEditor } from "../../editor/use-sop-editor";
import { SopCanvasViewport } from "../../editor/components/SopCanvasViewport";
import { SopContainerScopeBar } from "../../editor/components/SopContainerScopeBar";

function RunCanvas({ definition, run, theme, onSelect }: {
  definition: WorkflowDraft; run: WorkflowRunSnapshot | null; theme: ThemeMode;
  onSelect: (node: WorkflowNode | null) => void;
}) {
  const editor = useSopEditor(definition, true);
  const flow = useReactFlow();
  useEffect(() => { onSelect(editor.selectedNode?.data.node ?? null); }, [editor.selectedNode?.id, onSelect]);
  return <div className="sop-main">
    <SopContainerScopeBar crumbs={editor.scopeCrumbs} onNavigate={editor.navigateToScope} onExit={editor.exitContainer} />
    <SopCanvasViewport editor={editor} theme={theme} panMode={false} onInspect={() => {}} readOnly run={run} />
    <button type="button" className="sop-run-fit" onClick={() => { void flow.fitView({ padding: 0.25, maxZoom: 0.9 }); }}>适合窗口</button>
  </div>;
}

/** 独立于编辑草稿的只读执行画布；容器内部仍可导航查看。 */
export function SopRunCanvas(props: Parameters<typeof RunCanvas>[0]) {
  return <ReactFlowProvider><RunCanvas {...props} /></ReactFlowProvider>;
}
