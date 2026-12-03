import { afterEach, describe, expect, it, vi } from "vitest";
import { builtinNodeRegistry, type AgentVersion, type WorkflowNode, type WorkflowVersion } from "@orbit/workflow-core";
import { SopDatabase } from "../../../src/storage/sop-database.js";
import { SqliteSopsRepository } from "../../../src/sops/sqlite-sops.repository.js";
import { SopsService } from "../../../src/sops/sops.service.js";
import { OrganizationOperationsService } from "../../../src/identity/organization-operations.service.js";
import { OrganizationModelConnectionsRepository } from "../../../src/models/organization-model-connections.repository.js";
import { assertOrganizationWorkflowModels } from "../../../src/models/workflow-model-references.js";
import { runWithOrganizationAuthorization } from "../../../src/identity/organization-authorization.js";
import { verifiedIdentityFromClaims } from "../../../src/identity/organization-claims.js";
import { createTestDraft } from "../sops/test-fixtures.js";
import { WorkflowRunsService } from "../../../src/workflow-runs/workflow-runs.service.js";
import { SqliteWorkflowRunsRepository } from "../../../src/workflow-runs/sqlite-workflow-runs.repository.js";

const databases: SopDatabase[] = [];
afterEach(() => { for (const database of databases.splice(0)) database.onModuleDestroy(); });
const as = <T>(roles: string[], operation: () => T, tenantId = "alpha", issuer = "https://id.example") => runWithOrganizationAuthorization(verifiedIdentityFromClaims({
  iss: issuer, sub: "alice", organization: { org: { id: tenantId } }, orbit_org_roles: { [tenantId]: roles },
}), operation);
function llm(reference: string): WorkflowNode {
  const definition = builtinNodeRegistry.get("llm")!;
  const config = { ...definition.createDefaultConfig(), model: reference, prompt: { kind: "literal" as const, value: "hello" } };
  return { kind: "builtin", type: "llm", id: "model", label: "模型", version: 1, position: { x: 0, y: 80 }, config, ports: definition.createPorts(config) };
}
function fixture() {
  const database = new SopDatabase({ sopDatabasePath: ":memory:", requireTenantContext: true }); databases.push(database);
  const models = new OrganizationModelConnectionsRepository(database);
  const sops = new SqliteSopsRepository(database);
  const operations = new OrganizationOperationsService(database);
  const service = new SopsService(sops, database, operations);
  const connection = as(["admin"], () => models.create({ name: "模型", provider: "openai", modelId: "test", credential: { name: "primary", version: 1 } }));
  return { database, models, service, sops, connection };
}

describe("Workflow 的组织模型引用校验", () => {
  it("发布者可发布固定组织引用，无需密钥或使用权；全局、跨组织、跨 issuer 引用不能发布", async () => {
    const { service, connection, sops } = fixture();
    const draft = createTestDraft(); draft.nodes.splice(1, 0, llm(connection.reference));
    draft.edges = [
      { id: "a", source: { nodeId: "start", portId: "out" }, target: { nodeId: "model", portId: "in" } },
      { id: "b", source: { nodeId: "model", portId: "text" }, target: { nodeId: "end", portId: "in" } },
    ];
    as(["editor"], () => service.createDraft(draft));
    await expect(as(["publisher"], () => service.publish(draft.id, { expectedRevision: 0 }))).resolves.toMatchObject({ workflowId: draft.id });
    for (const [tenant, issuer] of [["beta", "https://id.example"], ["alpha", "https://other.example"]]) {
      await as(["admin"], async () => {
        sops.createDraft(draft);
        await expect(service.publish(draft.id, { expectedRevision: 0 })).rejects.toMatchObject({ code: "MODEL_CONNECTION_NOT_FOUND" });
        expect(sops.listVersions(draft.id)).toEqual([]);
      }, tenant, issuer);
    }
    for (const reference of ["openai/model", "connection:local", "unset-model", "alias"]) {
      await as(["admin"], async () => {
        const current = sops.getDraft(draft.id)!;
        service.saveDraft(draft.id, { expectedRevision: current.revision, draft: { ...current, nodes: [current.nodes[0]!, llm(reference), current.nodes[2]!] } });
        await expect(service.publish(draft.id, { expectedRevision: current.revision + 1 })).rejects.toMatchObject({ code: "WORKFLOW_MODEL_REFERENCE_INVALID" });
      });
    }
  });

  it("固定历史引用可用，停用后新发布拒绝；hash 异步窗口内停用也必须阻止发布", async () => {
    const { service, models, connection } = fixture();
    const draft = createTestDraft(); draft.nodes.splice(1, 0, llm(connection.reference));
    draft.edges = [{ id: "a", source: { nodeId: "start", portId: "out" }, target: { nodeId: "model", portId: "in" } },
      { id: "b", source: { nodeId: "model", portId: "text" }, target: { nodeId: "end", portId: "in" } }];
    await as(["admin"], async () => {
      service.createDraft(draft);
      models.update(connection.id, 1, { name: "新模型", provider: "openai", modelId: "new", credential: { name: "primary", version: 2 } });
      await service.publish(draft.id, { expectedRevision: 0 });
      const pending = service.publish(draft.id, { expectedRevision: 0 });
      models.setDeleted(connection.id, 2, true);
      await expect(pending).rejects.toMatchObject({ code: "MODEL_CONNECTION_DELETED" });
    });
  });

  it("递归检查容器、子工作流和 Agent 版本，执行前再次检查使用权", () => {
    const { models, connection } = fixture();
    const definition = builtinNodeRegistry.get("iteration")!;
    const config = definition.createDefaultConfig(); config.body.nodes.push(llm("alias"));
    const container: WorkflowNode = { kind: "builtin", id: "container", type: "iteration", version: 1, label: "迭代", position: { x: 0, y: 0 }, config, ports: definition.createPorts(config) };
    as(["admin"], () => {
      expect(() => assertOrganizationWorkflowModels([container], { models, workflowVersion: () => null })).toThrowError(expect.objectContaining({ code: "WORKFLOW_MODEL_REFERENCE_INVALID" }));
      const sub = builtinNodeRegistry.get("subworkflow")!;
      const subConfig = { ...sub.createDefaultConfig(), workflowId: "child", versionId: "v1", contentHash: "hash" };
      const node: WorkflowNode = { kind: "builtin", id: "sub", type: "subworkflow", version: 1, label: "子流程", position: { x: 0, y: 0 }, config: subConfig, ports: sub.createPorts(subConfig) };
      const version: WorkflowVersion = { schemaVersion: 2, id: "v1", workflowId: "child", version: 1, contentHash: "hash", createdAt: 1, createdBy: "alice", nodes: [llm("connection:local")], edges: [] };
      expect(() => assertOrganizationWorkflowModels([node], { models, workflowVersion: () => version })).toThrowError(expect.objectContaining({ code: "WORKFLOW_MODEL_REFERENCE_INVALID" }));
      let checked = false;
      assertOrganizationWorkflowModels([llm(connection.reference)], { models, workflowVersion: () => null, requireUse: () => { checked = true; } });
      expect(checked).toBe(true);
      const agent = builtinNodeRegistry.get("agent")!;
      const agentConfig = { ...agent.createDefaultConfig(), agentProfileId: "assistant", agentVersionId: "av1" };
      const agentNode: WorkflowNode = { kind: "builtin", id: "agent", type: "agent", version: 1, label: "Agent", position: { x: 0, y: 0 }, config: agentConfig, ports: agent.createPorts(agentConfig) };
      const agentVersion: AgentVersion = { id: "av1", agentProfileId: "assistant", version: 1, contentHash: "hash", name: "助手", description: "", instructions: [],
        modelId: "global-alias", toolPolicy: { allowedToolIds: [] }, skillPolicy: { bindings: [] }, outputSchema: agentConfig.outputSchema, createdBy: "alice", releaseNotes: "", createdAt: 1 };
      const agentVersions = { resolvePublishedVersion: () => agentVersion };
      expect(() => assertOrganizationWorkflowModels([agentNode], { models, workflowVersion: () => null, agentVersions })).toThrowError(expect.objectContaining({ code: "WORKFLOW_MODEL_REFERENCE_INVALID" }));
      agentVersion.modelId = connection.reference;
      expect(() => assertOrganizationWorkflowModels([agentNode], { models, workflowVersion: () => null, agentVersions })).not.toThrow();
      agentVersion.modelId = undefined;
      expect(() => assertOrganizationWorkflowModels([agentNode], { models, workflowVersion: () => null, agentVersions })).toThrowError(expect.objectContaining({ code: "WORKFLOW_MODEL_REFERENCE_INVALID" }));
    });
  });

  it("启动前检查草稿与生产快照，组织不符或已停用均不能请求 Agent", async () => {
    const { database, models, service, sops, connection } = fixture();
    const draft = createTestDraft(); draft.nodes.splice(1, 0, llm(connection.reference));
    draft.edges = [{ id: "a", source: { nodeId: "start", portId: "out" }, target: { nodeId: "model", portId: "in" } },
      { id: "b", source: { nodeId: "model", portId: "text" }, target: { nodeId: "end", portId: "in" } }];
    const startWorkflowRun = vi.fn(async () => ({ ok: true as const, status: 403, body: { ok: false, error: { code: "SAAS_CAPABILITY_NOT_ISOLATED" } } }));
    const agent = { startWorkflowRun, workflowRun: vi.fn(), cancelWorkflowRun: vi.fn(), resumeWorkflowRun: vi.fn(), workflowEventStream: vi.fn() };
    const operations = new OrganizationOperationsService(database);
    const requirePermission = vi.spyOn(operations, "require");
    const runs = new WorkflowRunsService(agent, sops, new SqliteWorkflowRunsRepository(database), { resolvePublishedVersion: () => undefined }, database, operations);
    await as(["admin"], async () => {
      service.createDraft(draft);
      const version = await service.publish(draft.id, { expectedRevision: 0 });
      await expect(runs.start({ workflowId: draft.id, mode: "production", versionId: version.id })).rejects.toMatchObject({ code: "SAAS_CAPABILITY_NOT_ISOLATED" });
      expect(runs.list(draft.id)).toEqual([]);
      expect(startWorkflowRun).toHaveBeenCalledTimes(1);
      expect(requirePermission).toHaveBeenCalledWith("model.use");
      models.setDeleted(connection.id, 1, true);
      await expect(runs.start({ workflowId: draft.id, mode: "production", versionId: version.id })).rejects.toMatchObject({ code: "MODEL_CONNECTION_DELETED" });
      await expect(runs.start({ workflowId: draft.id, mode: "draft" })).rejects.toMatchObject({ code: "MODEL_CONNECTION_DELETED" });
      expect(startWorkflowRun).toHaveBeenCalledTimes(1);
    });
    for (const [tenant, issuer] of [["beta", "https://id.example"], ["alpha", "https://other.example"]]) {
      await as(["admin"], async () => {
        sops.createDraft(draft);
        await expect(runs.start({ workflowId: draft.id, mode: "draft", draft })).rejects.toMatchObject({ code: "MODEL_CONNECTION_NOT_FOUND" });
      }, tenant, issuer);
    }
    expect(startWorkflowRun).toHaveBeenCalledTimes(1);
  });
});
