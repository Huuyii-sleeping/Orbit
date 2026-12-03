import { OrganizationOperationsService } from "../../../src/identity/organization-operations.service.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_WORKFLOW_STAGE_E_CAPABILITIES,
  builtinNodeRegistry,
  type WorkflowStageECapabilityRegistry,
} from "@orbit/workflow-core";
import { SqliteAgentVersionRepository } from "../../../src/agents/sqlite-agent-version.repository.js";
import { SopDatabase } from "../../../src/storage/sop-database.js";
import { SopRevisionConflictError, SopValidationError } from "../../../src/sops/sops.errors.js";
import { SopsService } from "../../../src/sops/sops.service.js";
import { SqliteSopsRepository } from "../../../src/sops/sqlite-sops.repository.js";
import { createTestDraft } from "./test-fixtures.js";

const roots: string[] = [];
const CLOSED_STAGE_E_CAPABILITIES = {
  parallelMerge: false,
  parallelFailFast: false,
  iteration: false,
  boundedLoop: false,
  nestedWorkflow: false,
  agentNode: false,
  humanApproval: false,
  restartResume: false,
} satisfies WorkflowStageECapabilityRegistry;

async function setup(stageECapabilities: WorkflowStageECapabilityRegistry = DEFAULT_WORKFLOW_STAGE_E_CAPABILITIES) {
  const dataRoot = await mkdtemp(join(tmpdir(), "orbit-sops-service-"));
  roots.push(dataRoot);
  const database = new SopDatabase({ sopDataRoot: dataRoot });
  const repository = new SqliteSopsRepository(database);
  const agentVersions = new SqliteAgentVersionRepository(database);
  return {
    database,
    agentVersions,
    service: new SopsService(repository, database, new OrganizationOperationsService(database), agentVersions, stageECapabilities),
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((value) => rm(value, { recursive: true, force: true })));
});

describe("SopsService", () => {
  it("本地人工审批可校验和发布，未知策略明确阻断", async () => {
    const { database, service } = await setup();
    try {
      const source = createTestDraft("local-approval-publish");
      const definition = builtinNodeRegistry.get("human-approval")!;
      const config = { ...definition.createDefaultConfig(), policyId: "local-manual" };
      const approval = { kind: "builtin" as const, id: "approval", type: "human-approval" as const, version: definition.version, label: "审批", position: { x: 0, y: 0 }, config, ports: definition.createPorts(config) };
      const draft = { ...source, nodes: [source.nodes[0]!, approval, source.nodes[1]!], edges: [
        { id: "s-a", source: { nodeId: "start", portId: "out" }, target: { nodeId: "approval", portId: "in" } },
        { id: "a-e", source: { nodeId: "approval", portId: "approved" }, target: { nodeId: "end", portId: "in" } },
      ] };
      expect(service.previewImport(draft).publishable).toBe(true);
      service.createDraft(draft);
      await expect(service.publish(draft.id, { expectedRevision: 0 })).resolves.toMatchObject({ workflowId: draft.id });
      const unknown = { ...draft, nodes: [source.nodes[0]!, { ...approval, config: { ...config, policyId: "unknown-policy" } }, source.nodes[1]!] };
      expect(service.previewImport(unknown).diagnostics).toContainEqual(expect.objectContaining({ code: "approval.policy-missing" }));
    } finally { database.onModuleDestroy(); }
  });

  it("允许保存阶段 E 草稿，但按单项 capability 阻止生产发布", async () => {
    const { database, service } = await setup(CLOSED_STAGE_E_CAPABILITIES);
    try {
      const source = createTestDraft("stage-e-capability-gate");
      const definition = builtinNodeRegistry.get("iteration")!;
      const config = definition.createDefaultConfig();
      const iteration = {
        kind: "builtin" as const,
        id: "iteration",
        type: "iteration" as const,
        version: definition.version,
        label: "迭代",
        position: { x: 0, y: 80 },
        config,
        ports: definition.createPorts(config),
      };
      const created = service.createDraft({
        ...source,
        nodes: [source.nodes[0]!, iteration, source.nodes[1]!],
        edges: [
          { id: "start-iteration", source: { nodeId: "start", portId: "out" }, target: { nodeId: "iteration", portId: "items" } },
          { id: "iteration-end", source: { nodeId: "iteration", portId: "results" }, target: { nodeId: "end", portId: "in" } },
        ],
      });

      await expect(service.publish(created.id, { expectedRevision: 0 })).rejects.toMatchObject({
        metadata: {
          diagnostics: expect.arrayContaining([
            expect.objectContaining({ code: "runtime.capability-disabled", message: expect.stringContaining("iteration") }),
          ]),
        },
      });
      expect(service.getDraft(created.id).nodes).toContainEqual(iteration);
    } finally {
      database.onModuleDestroy();
    }
  });

  it("共享生产矩阵继续拒绝 fail-fast 并行发布", async () => {
    const { database, service } = await setup();
    try {
      const source = createTestDraft("parallel-capability-gate");
      const definition = builtinNodeRegistry.get("parallel")!;
      const config = definition.createDefaultConfig();
      config.failurePolicy = "fail-fast";
      const parallel = {
        kind: "builtin" as const,
        id: "parallel",
        type: "parallel" as const,
        version: definition.version,
        label: "并行",
        position: { x: 0, y: 80 },
        config,
        ports: definition.createPorts(config),
      };
      const created = service.createDraft({
        ...source,
        nodes: [source.nodes[0]!, parallel, source.nodes[1]!],
        edges: [
          { id: "start-parallel", source: { nodeId: "start", portId: "out" }, target: { nodeId: "parallel", portId: "in" } },
        ],
      });

      await expect(service.publish(created.id, { expectedRevision: 0 })).rejects.toMatchObject({
        metadata: {
          diagnostics: expect.arrayContaining([
            expect.objectContaining({ code: "runtime.capability-disabled", message: expect.stringContaining("parallelFailFast") }),
          ]),
        },
      });
    } finally {
      database.onModuleDestroy();
    }
  });

  it("自动保存使用 expectedRevision 并返回最新冲突草稿", async () => {
    const { database, service } = await setup();
    try {
      const created = service.createDraft(createTestDraft());
      const saved = service.saveDraft(created.id, { expectedRevision: 0, draft: { ...created, name: "自动保存" } });
      expect(saved.revision).toBe(1);
      expect(() => service.saveDraft(created.id, { expectedRevision: 0, draft: created })).toThrow(SopRevisionConflictError);
    } finally {
      database.onModuleDestroy();
    }
  });

  it("发布执行静态预检、生成 hash 并追加不可变版本", async () => {
    const { database, service } = await setup();
    try {
      const created = service.createDraft(createTestDraft());
      const version = await service.publish(created.id, { expectedRevision: 0, createdBy: "tester", releaseNotes: "v1" });
      expect(version.version).toBe(1);
      expect(version.contentHash).toMatch(/^[a-f0-9]{64}$/);
      expect(service.listVersions(created.id)).toHaveLength(1);
      service.saveDraft(created.id, { expectedRevision: 0, draft: { ...created, name: "草稿已变化" } });
      expect(service.getVersion(created.id, version.id).metadata).toMatchObject({ name: "测试工作流", sourceRevision: 0 });

      const invalid = service.createDraft({ ...createTestDraft("invalid"), edges: [] });
      await expect(service.publish(invalid.id, { expectedRevision: 0 })).rejects.toBeInstanceOf(SopValidationError);
    } finally {
      database.onModuleDestroy();
    }
  });

  it("发布 Agent 节点时使用同一不可变 AgentVersion resolver", async () => {
    const { database, agentVersions, service } = await setup();
    try {
      const source = createTestDraft("agent-version-workflow");
      const definition = builtinNodeRegistry.get("agent")!;
      const config = definition.createDefaultConfig();
      const version = agentVersions.publish({
        agentProfileId: "profile-1",
        contentHash: "agent-hash-1",
        name: "发布 Agent",
        description: "",
        instructions: ["执行节点。"],
        toolPolicy: { allowedToolIds: [] },
        skillPolicy: { bindings: [] },
        outputSchema: config.outputSchema,
        createdBy: "tester",
        releaseNotes: "",
        createdAt: 1,
      });
      config.agentProfileId = version.agentProfileId;
      config.agentVersionId = version.id;
      const agentNode = {
        kind: "builtin" as const,
        id: "agent",
        type: "agent" as const,
        version: definition.version,
        label: "Agent",
        position: { x: 0, y: 80 },
        config,
        ports: definition.createPorts(config),
      };
      const created = service.createDraft({
        ...source,
        nodes: [source.nodes[0]!, agentNode, source.nodes[1]!],
        edges: [
          { id: "start-agent", source: { nodeId: "start", portId: "out" }, target: { nodeId: "agent", portId: "in" } },
          { id: "agent-end", source: { nodeId: "agent", portId: "result" }, target: { nodeId: "end", portId: "in" } },
        ],
      });
      expect(service.listDraftValidations()).toContainEqual(expect.objectContaining({ workflowId: created.id, revision: created.revision, result: expect.objectContaining({ ok: true }) }));
      expect(service.previewImport(created).publishable).toBe(true);
      await expect(service.publish(created.id, { expectedRevision: 0 })).resolves.toMatchObject({ workflowId: created.id });

      const mismatched = service.createDraft({
        ...source,
        id: "agent-version-mismatch",
        nodes: [source.nodes[0]!, { ...agentNode, config: { ...config, outputSchema: { type: "number" } } }, source.nodes[1]!],
        edges: [
          { id: "start-agent", source: { nodeId: "start", portId: "out" }, target: { nodeId: "agent", portId: "in" } },
          { id: "agent-end", source: { nodeId: "agent", portId: "result" }, target: { nodeId: "end", portId: "in" } },
        ],
      });
      expect(service.listDraftValidations()).toContainEqual(expect.objectContaining({ workflowId: mismatched.id, result: expect.objectContaining({ ok: false }) }));
      await expect(service.publish(mismatched.id, { expectedRevision: 0 })).rejects.toBeInstanceOf(SopValidationError);
    } finally {
      database.onModuleDestroy();
    }
  });

  it("发布 Subworkflow 节点时使用同一不可变 WorkflowVersion resolver", async () => {
    const { database, service } = await setup();
    try {
      const childDraft = service.createDraft(createTestDraft("child-workflow"));
      const childVersion = await service.publish(childDraft.id, { expectedRevision: 0, createdBy: "tester" });
      const parentSource = createTestDraft("parent-workflow");
      const definition = builtinNodeRegistry.get("subworkflow")!;
      const config = definition.createDefaultConfig();
      config.workflowId = childVersion.workflowId;
      config.versionId = childVersion.id;
      config.contentHash = childVersion.contentHash;
      const subworkflowNode = {
        kind: "builtin" as const,
        id: "subworkflow",
        type: "subworkflow" as const,
        version: definition.version,
        label: "子流程",
        position: { x: 0, y: 80 },
        config,
        ports: definition.createPorts(config),
      };
      const parent = service.createDraft({
        ...parentSource,
        nodes: [parentSource.nodes[0]!, subworkflowNode, parentSource.nodes[1]!],
        edges: [
          { id: "start-subworkflow", source: { nodeId: "start", portId: "out" }, target: { nodeId: "subworkflow", portId: "in" } },
          { id: "subworkflow-end", source: { nodeId: "subworkflow", portId: "result" }, target: { nodeId: "end", portId: "in" } },
        ],
      });

      expect(service.listDraftValidations()).toContainEqual(expect.objectContaining({ workflowId: parent.id, result: expect.objectContaining({ ok: true }) }));
      expect(service.previewImport(parent).publishable).toBe(true);
      await expect(service.publish(parent.id, { expectedRevision: 0 })).resolves.toMatchObject({ workflowId: parent.id });
      const mismatched = service.createDraft({
        ...parentSource,
        id: "parent-workflow-mismatch",
        nodes: [
          parentSource.nodes[0]!,
          { ...subworkflowNode, config: { ...config, contentHash: "tampered" } },
          parentSource.nodes[1]!,
        ],
        edges: [
          { id: "start-subworkflow", source: { nodeId: "start", portId: "out" }, target: { nodeId: "subworkflow", portId: "in" } },
          { id: "subworkflow-end", source: { nodeId: "subworkflow", portId: "result" }, target: { nodeId: "end", portId: "in" } },
        ],
      });
      await expect(service.publish(mismatched.id, { expectedRevision: 0 })).rejects.toBeInstanceOf(SopValidationError);
    } finally {
      database.onModuleDestroy();
    }
  });

  it("比较版本并从历史版本创建独立新草稿", async () => {
    const { database, service } = await setup();
    try {
      const created = service.createDraft(createTestDraft());
      const v1 = await service.publish(created.id, { expectedRevision: 0 });
      const saved = service.saveDraft(created.id, { expectedRevision: 0, draft: { ...created, name: "第二版" } });
      const v2 = await service.publish(created.id, { expectedRevision: saved.revision });
      expect(service.diffVersions(created.id, v1.id, v2.id).fields.nameChanged).toBe(true);
      const restored = service.createDraftFromVersion(created.id, v1.id);
      expect(restored.id).not.toBe(created.id);
      expect(restored.metadata).toMatchObject({ sourceWorkflowId: created.id, sourceVersionId: v1.id });
    } finally {
      database.onModuleDestroy();
    }
  });

  it("预检 v1 导入并从发布版本创建版本化模板", async () => {
    const { database, service } = await setup();
    try {
      const preview = service.previewImport({
        id: "legacy",
        name: "旧流程",
        summary: "v1",
        updatedAt: Date.now(),
        nodes: [
          { id: "start", type: "start", label: "开始", position: { x: 0, y: 0 } },
          { id: "end", type: "end", label: "结束", position: { x: 0, y: 160 } },
        ],
        edges: [{ id: "edge", source: "start", target: "end" }],
      });
      expect(preview.migrated).toBe(true);
      expect(preview.draft.schemaVersion).toBe(2);

      const created = service.createDraft(createTestDraft());
      const version = await service.publish(created.id, { expectedRevision: 0 });
      const templateV1 = service.saveTemplate({ name: "评审模板", sourceVersionId: version.id, parameterSchema: { type: "object" } });
      const templateV2 = service.saveTemplate({ id: templateV1.id, name: "评审模板 2", sourceVersionId: version.id });
      expect(templateV2.version).toBe(2);
      const fromTemplate = service.createDraftFromTemplate(templateV1.id, 1, { owner: "Orbit" });
      expect(fromTemplate.metadata).toMatchObject({ template: { id: templateV1.id, version: 1, parameters: { owner: "Orbit" } } });
    } finally {
      database.onModuleDestroy();
    }
  });

  it("导入导出时无损保留未知节点并阻止其发布", async () => {
    const { database, service } = await setup();
    try {
      const draft = createTestDraft("unknown-node-workflow");
      const unknownNode = {
        kind: "unknown" as const,
        id: "custom-node",
        type: "vendor.custom",
        version: 7,
        label: "供应商节点",
        position: { x: 240, y: 80 },
        ports: { inputs: [], outputs: [] },
        original: { plugin: "vendor", config: { prompt: "保持原样", enabled: true } },
      };
      const preview = service.previewImport({ ...draft, nodes: [...draft.nodes, unknownNode] });
      expect(preview.publishable).toBe(false);
      expect(preview.diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: "node.unsupported", location: { kind: "node", nodeId: unknownNode.id } }),
      ]));

      const imported = service.importDraft(preview.draft);
      expect(service.exportDraft(imported.id).nodes).toContainEqual(unknownNode);
      await expect(service.publish(imported.id, { expectedRevision: 0 })).rejects.toBeInstanceOf(SopValidationError);
    } finally {
      database.onModuleDestroy();
    }
  });
});
