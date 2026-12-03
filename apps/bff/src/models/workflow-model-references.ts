import type { AgentVersionResolver, WorkflowNode, WorkflowVersion } from "@orbit/workflow-core";
import type { OrganizationModelConnectionsRepository } from "./organization-model-connections.repository.js";
import { OrganizationModelConnectionError } from "./organization-model-connection-input.js";

/** 发布/运行共同校验组织固定模型引用，不能通过容器、子工作流或 Agent 版本隐藏全局模型。 */
export function assertOrganizationWorkflowModels(nodes: readonly WorkflowNode[], options: {
  models: Pick<OrganizationModelConnectionsRepository, "forUse">;
  workflowVersion(workflowId: string, versionId: string): WorkflowVersion | null;
  agentVersions?: AgentVersionResolver;
  requireUse?: () => void;
}): void {
  const visited = new Set<string>();
  const checkedModels = new Set<string>();
  let visitedNodes = 0;
  const model = (reference: unknown) => {
    options.requireUse?.();
    if (typeof reference !== "string" || !/^org-connection:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(reference)) {
      throw new OrganizationModelConnectionError(422, "WORKFLOW_MODEL_REFERENCE_INVALID", "组织工作流必须使用本组织的固定模型连接修订。");
    }
    if (checkedModels.has(reference)) return;
    options.models.forUse(reference);
    checkedModels.add(reference);
  };
  const visit = (items: readonly WorkflowNode[], depth: number) => {
    if (depth > 32) throw new OrganizationModelConnectionError(422, "WORKFLOW_MODEL_REFERENCE_INVALID", "模型引用依赖深度超限。");
    for (const node of items) {
      if (++visitedNodes > 10_000) throw new OrganizationModelConnectionError(422, "WORKFLOW_MODEL_REFERENCE_INVALID", "模型引用依赖规模超限。");
      if (node.kind !== "builtin") continue;
      if (node.type === "llm") model(node.config.model);
      if (node.type === "iteration" || node.type === "loop") visit(node.config.body.nodes, depth + 1);
      if (node.type === "agent") {
        const version = options.agentVersions?.resolvePublishedVersion(node.config.agentProfileId, node.config.agentVersionId);
        if (!version || version.id !== node.config.agentVersionId || version.agentProfileId !== node.config.agentProfileId) {
          throw new OrganizationModelConnectionError(404, "WORKFLOW_MODEL_DEPENDENCY_NOT_FOUND", "组织模型依赖的 Agent 版本不存在。");
        }
        model(version.modelId);
      }
      if (node.type !== "subworkflow") continue;
      const key = JSON.stringify([node.config.workflowId, node.config.versionId]);
      const version = options.workflowVersion(node.config.workflowId, node.config.versionId);
      if (!version || version.contentHash !== node.config.contentHash) {
        throw new OrganizationModelConnectionError(404, "WORKFLOW_MODEL_DEPENDENCY_NOT_FOUND", "组织模型依赖的工作流版本不存在或不匹配。");
      }
      if (visited.has(key)) continue;
      visited.add(key); visit(version.nodes, depth + 1);
    }
  };
  visit(nodes, 0);
}
