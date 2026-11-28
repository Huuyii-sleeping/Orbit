import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { builtinNodeRegistry } from "@orbit/workflow-core";
import { ConditionInspector } from "./ConditionInspector";
import type { NodeConfigInspectorProps } from "../types";

function props(): NodeConfigInspectorProps {
  const definition = builtinNodeRegistry.get("condition")!;
  const config = definition.createDefaultConfig();
  return {
    node: { kind: "builtin", id: "condition", type: "condition", version: 1, label: "判断", position: { x: 0, y: 0 }, config, ports: definition.createPorts(config) },
    onChange: vi.fn(), scopeNodes: [], currentWorkflowId: "qa", scopeDepth: 0, availableVariables: [], diagnostics: [],
    agentReferences: { state: "ready", options: [], message: "", refresh: vi.fn() }, workflowReferences: { state: "ready", options: [], message: "", refresh: vi.fn() },
  };
}

it("默认展示单个判断表达式、是/否出口与变量绑定入口", () => {
  const html = renderToStaticMarkup(<ConditionInspector {...props()} />);
  expect(html).toContain("判断表达式");
  expect(html).toContain("新增条件变量");
  expect(html).toContain('<code>true</code>');
  expect(html).toContain('<code>false</code>');
  expect(html).not.toContain("匹配表达式");
});

it("多路规则显示明确顺序、兜底说明与分支增删排序", () => {
  const input = props();
  if (input.node.kind !== "builtin" || input.node.type !== "condition") throw new Error("fixture");
  input.node.config.mode = "cases";
  const html = renderToStaticMarkup(<ConditionInspector {...input} />);
  expect(html).toContain("首个命中");
  expect(html).toContain("兜底");
  expect(html).toContain("添加条件分支");
  expect(html).toContain("上移分支");
  expect(html).toContain("删除条件分支");
});
