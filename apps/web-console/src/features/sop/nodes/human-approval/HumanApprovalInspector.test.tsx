import { renderToStaticMarkup } from "react-dom/server";
import { builtinNodeRegistry, LOCAL_MANUAL_APPROVAL_POLICY_ID } from "@orbit/workflow-core";
import { expect, it, vi } from "vitest";
import { HumanApprovalInspector } from "./HumanApprovalInspector";

it("新审批节点直接使用可发布的本地策略，旧策略保留且要求主动切换", () => {
  const definition = builtinNodeRegistry.get("human-approval")!;
  const config = definition.createDefaultConfig();
  expect(config.policyId).toBe(LOCAL_MANUAL_APPROVAL_POLICY_ID);
  const node = { kind: "builtin" as const, type: "human-approval" as const, id: "approval", label: "审批", version: definition.version, position: { x: 0, y: 0 }, config, ports: definition.createPorts(config) };
  const props = { onChange: vi.fn(), availableVariables: [], scopeNodes: [], currentWorkflowId: "qa", scopeDepth: 0, diagnostics: [],
    workflowReferences: { state: "ready" as const, options: [], message: "", refresh: vi.fn() },
    agentReferences: { state: "ready" as const, options: [], message: "", refresh: vi.fn() } };
  const html = renderToStaticMarkup(<HumanApprovalInspector node={node} {...props} />);
  expect(html).toContain("本地人工确认");
  expect(html).not.toContain("审批策略 ID");
  const oldHtml = renderToStaticMarkup(<HumanApprovalInspector node={{ ...node, config: { ...config, policyId: "legacy-policy" } }} {...props} />);
  expect(oldHtml).toContain("原策略：legacy-policy（不可发布）");
  expect(oldHtml).toContain('value="legacy-policy" selected=""');
});
