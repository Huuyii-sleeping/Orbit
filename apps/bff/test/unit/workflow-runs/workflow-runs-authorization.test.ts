import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SopDatabase } from "../../../src/storage/sop-database.js";
import { SqliteSopsRepository } from "../../../src/sops/sqlite-sops.repository.js";
import { SqliteWorkflowRunsRepository } from "../../../src/workflow-runs/sqlite-workflow-runs.repository.js";
import { WorkflowRunsService } from "../../../src/workflow-runs/workflow-runs.service.js";
import type { WorkflowRunSnapshot } from "../../../src/workflow-runs/workflow-runs.types.js";
import { OrganizationOperationsService } from "../../../src/identity/organization-operations.service.js";
import { runWithOrganizationAuthorization } from "../../../src/identity/organization-authorization.js";
import { verifiedIdentityFromClaims } from "../../../src/identity/organization-claims.js";
import { createTestDraft } from "../sops/test-fixtures.js";
import { builtinNodeRegistry } from "@orbit/workflow-core";

const databases: SopDatabase[] = [];
afterEach(() => databases.splice(0).forEach((db) => db.onModuleDestroy()));
const identity = (roles: string[], subject = "alice", tenantId = "org-a", issuer = "issuer") => verifiedIdentityFromClaims({
  iss: issuer, sub: subject, organization: { org: { id: tenantId } }, orbit_org_roles: { [tenantId]: roles },
});
const decision = { interruptId: "interrupt-1", action: "approve" as const, idempotencyKey: "private-key", data: { secret: "approval-body-secret" } };

function setup() {
  const database = new SopDatabase({ sopDatabasePath: ":memory:", requireTenantContext: true });
  databases.push(database);
  const sops = new SqliteSopsRepository(database);
  const runs = new SqliteWorkflowRunsRepository(database);
  let snapshot: WorkflowRunSnapshot = {
    id: "run-a", workflowId: "workflow-a", mode: "draft", status: "waiting", createdAt: Date.now(), inputs: {}, nodeRuns: {},
    waiting: { nodeId: "approval", reason: "approval", waiting: {
      kind: "approval", interruptId: "interrupt-1", approvalRequestId: "interrupt-1", deadline: Date.now() + 60_000,
      displayFields: [], decisionSchema: { type: "object" },
    } },
  };
  const response = () => ({ ok: true as const, status: 200, body: { ok: true, run: snapshot } });
  const agent = {
    startWorkflowRun: vi.fn(async () => response()), workflowRun: vi.fn(async () => response()),
    cancelWorkflowRun: vi.fn(async () => response()),
    resumeWorkflowRun: vi.fn(async () => { snapshot = { ...snapshot, status: "succeeded", waiting: undefined }; return response(); }),
    workflowEventStream: vi.fn(async () => new Response()),
  };
  const service = new WorkflowRunsService(agent, sops, runs, { resolvePublishedVersion: () => undefined }, database, new OrganizationOperationsService(database));
  runWithOrganizationAuthorization(identity(["editor"]), () => sops.createDraft(createTestDraft("workflow-a")));
  return { service, agent, runs, database, snapshot };
}

describe("Workflow 控制操作授权", () => {
  it("组织运行索引需要权限与工作流归属，并只返回当前组织的可信发起人", async () => {
    const { service, runs, snapshot } = setup();
    expect(() => service.list("workflow-a")).toThrowError(expect.objectContaining({ code: "PERMISSION_DENIED" }));
    await runWithOrganizationAuthorization(identity(["viewer"]), async () => {
      expect(() => service.list("")).toThrowError(expect.objectContaining({ statusCode: 400 }));
      expect(() => service.list(["workflow-a"])).toThrowError(expect.objectContaining({ statusCode: 400 }));
      runs.saveRun(snapshot, "alice");
      expect(service.list("workflow-a")).toEqual([expect.objectContaining({ id: "run-a", initiatedBy: "alice" })]);
      expect(await service.get("run-a")).toMatchObject({ initiatedBy: "alice" });
    });
    for (const outsider of [identity(["admin"], "mallory", "org-b"), identity(["admin"], "mallory", "org-a", "other-issuer")]) {
      runWithOrganizationAuthorization(outsider, () => {
        expect(() => service.list("workflow-a")).toThrowError(expect.objectContaining({ statusCode: 404 }));
      });
    }
  });

  it("分页继续查询时以可信组织和工作流为边界，不能通过传入其他组织的游标改变范围", () => {
    const { service, runs, database, snapshot } = setup();
    const asAlpha = identity(["viewer"]);
    const asBeta = identity(["viewer"], "mallory", "org-b");
    const cursor = runWithOrganizationAuthorization(asAlpha, () => {
      runs.saveRun({ ...snapshot, id: "alpha-new" }, "alice");
      runs.saveRun({ ...snapshot, id: "alpha-old", createdAt: snapshot.createdAt - 1 }, "alice");
      return service.listPage(snapshot.workflowId, "1").nextCursor;
    });
    expect(cursor).toBeTruthy();
    runWithOrganizationAuthorization(asBeta, () => {
      expect(() => service.listPage(snapshot.workflowId, "1", cursor)).toThrowError(expect.objectContaining({ statusCode: 404 }));
      new SqliteSopsRepository(database).createDraft(createTestDraft(snapshot.workflowId));
      runs.saveRun({ ...snapshot, id: "beta-old", createdAt: snapshot.createdAt - 1 }, "mallory");
      expect(service.listPage(snapshot.workflowId, "1", cursor)).toEqual({
        items: [expect.objectContaining({ id: "beta-old", initiatedBy: "mallory" })],
      });
    });
  });

  it("运行索引大小有界、不返回正文，老审批不会被新的终态记录挤出", () => {
    const { service, runs, snapshot } = setup();
    runWithOrganizationAuthorization(identity(["viewer"]), () => {
      runs.saveRun({ ...snapshot, createdAt: Date.now() - 1000, inputs: { secret: "sensitive-input" } }, "alice");
      for (let index = 0; index < 12; index++) runs.saveRun({ ...snapshot, id: `finished-${index}`, status: "succeeded", createdAt: Date.now() + index }, "alice");
      const records = service.list("workflow-a");
      expect(records).toHaveLength(10);
      expect(records[0]).toMatchObject({ id: "run-a", status: "waiting" });
      expect(records[0]).not.toHaveProperty("inputs");
      expect(records[0]).not.toHaveProperty("nodeRuns");
    });
  });

  it("运行历史可以跨过同一时间戳翻页，状态变化和游标记录删除后仍可继续查询", () => {
    const { service, runs, database, snapshot } = setup();
    runWithOrganizationAuthorization(identity(["viewer"]), () => {
      const createdAt = snapshot.createdAt;
      runs.saveRun({ ...snapshot, id: "pending", createdAt: createdAt - 1 }, "alice");
      for (let index = 0; index < 12; index++) {
        runs.saveRun({ ...snapshot, id: `done-${String(index).padStart(2, "0")}`, status: "succeeded", createdAt }, "alice");
      }
      const page = service.listPage("workflow-a", "10");
      expect(page.items.map(({ id }) => id)).toEqual([
        "pending", "done-11", "done-10", "done-09", "done-08", "done-07", "done-06", "done-05", "done-04", "done-03",
      ]);
      expect(page.nextCursor).toBeTruthy();
      runs.saveRun({ ...snapshot, id: "pending", status: "succeeded", finishedAt: createdAt });
      runs.saveRun({ ...snapshot, id: "new", createdAt: createdAt + 1 });
      database.database.prepare("delete from workflow_runs where id = ?").run("done-03");
      expect(service.listPage("workflow-a", "10", page.nextCursor)).toEqual({
        items: ["done-02", "done-01", "done-00", "pending"].map((id) => expect.objectContaining({ id })),
      });
      for (const [limit, cursor] of [["0", undefined], ["101", undefined], [["10"], undefined], [undefined, ""], [undefined, "invalid"]]) {
        expect(() => service.listPage("workflow-a", limit, cursor)).toThrowError(expect.objectContaining({ statusCode: 400 }));
      }
    });
  });

  it("SaaS 草稿不能通过自报审批策略声明其有效，未知策略在访问 Agent 前拒绝", async () => {
    const { service, agent } = setup();
    const draft = createTestDraft("workflow-a");
    const definition = builtinNodeRegistry.get("human-approval")!;
    const config = { ...definition.createDefaultConfig(), policyId: "forged-policy" };
    draft.nodes.push({ kind: "builtin", id: "approval", type: "human-approval", version: definition.version,
      label: "审批", position: { x: 0, y: 80 }, config, ports: definition.createPorts(config) });
    await runWithOrganizationAuthorization(identity(["editor"]), async () => {
      await expect(service.start({ workflowId: "workflow-a", mode: "draft", draft })).rejects.toMatchObject({ code: "WORKFLOW_APPROVAL_POLICY_UNAVAILABLE" });
    });
    expect(agent.startWorkflowRun).not.toHaveBeenCalled();
  });

  it("可信发起人随运行保存，查询和后续快照不能覆盖；管理员也不能自审批", async () => {
    const { service, runs, agent, snapshot, database } = setup();
    await runWithOrganizationAuthorization(identity(["admin"]), async () => {
      await service.start({ workflowId: "workflow-a", mode: "draft" });
      expect(runs.getInitiator("run-a")).toBe("alice");
      runs.saveRun(snapshot, "forged-bob");
      expect(runs.getInitiator("run-a")).toBe("alice");
      expect(() => database.database.prepare("update workflow_runs set initiated_by = 'bob' where id = 'run-a'").run()).toThrow(/immutable/);
      await expect(service.resume("run-a", decision)).rejects.toMatchObject({ statusCode: 403, code: "WORKFLOW_SELF_APPROVAL_FORBIDDEN" });
      expect(agent.workflowRun).not.toHaveBeenCalled();
      expect(agent.resumeWorkflowRun).not.toHaveBeenCalled();
    });
  });

  it("查看者不能运行、取消或审批，角色检查发生在访问上游之前", async () => {
    const { service, runs, agent, snapshot } = setup();
    await runWithOrganizationAuthorization(identity(["viewer"], "bob"), async () => {
      runs.saveRun(snapshot, "alice");
      await expect(service.start({ workflowId: "workflow-a", mode: "draft" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      await expect(service.cancel("run-a")).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      await expect(service.resume("run-a", decision)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      expect(agent.startWorkflowRun).not.toHaveBeenCalled();
      expect(agent.cancelWorkflowRun).not.toHaveBeenCalled();
      expect(agent.resumeWorkflowRun).not.toHaveBeenCalled();
      expect(agent.workflowRun).not.toHaveBeenCalled();
      expect(await service.get("run-a")).toMatchObject({ id: "run-a" });
      expect(runs.getInitiator("run-a")).toBe("alice");
    });
  });

  it("有审批权的其他成员可重试审批，审计保留真实身份与键哈希，不保存审批正文", async () => {
    const { service, database, runs } = setup();
    await runWithOrganizationAuthorization(identity(["operator"]), () => service.start({ workflowId: "workflow-a", mode: "draft" }));
    await runWithOrganizationAuthorization(identity(["approver"], "bob"), async () => {
      await expect(service.resume("run-a", decision)).resolves.toMatchObject({ status: "succeeded" });
      await expect(service.resume("run-a", decision)).resolves.toMatchObject({ status: "succeeded" });
      expect(runs.getInitiator("run-a")).toBe("alice");
      await expect(service.start({ workflowId: "workflow-a", mode: "draft" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    });
    const rows = database.database.prepare("select subject, action, phase, detail_json from organization_audit_events where action = 'workflow.approve'").all();
    expect(rows).toHaveLength(4);
    expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ subject: "bob", phase: "succeeded" })]));
    expect(JSON.stringify(rows)).not.toContain("private-key");
    expect(JSON.stringify(rows)).not.toContain("approval-body-secret");
    expect(JSON.parse(rows[0].detail_json)).toMatchObject({ interruptId: "interrupt-1", decision: "approve", idempotencyKeyHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(() => database.database.prepare("delete from organization_audit_events").run()).toThrow(/immutable/);
  });

  it("历史运行缺少可信发起人时拒绝审批，不能通过后续写回补成任意用户", async () => {
    const { service, runs, snapshot, agent } = setup();
    await runWithOrganizationAuthorization(identity(["approver"], "bob"), async () => {
      runs.saveRun(snapshot);
      runs.saveRun(snapshot, "mallory");
      expect(runs.getInitiator(snapshot.id)).toBeNull();
      await expect(service.resume(snapshot.id, decision)).rejects.toMatchObject({ code: "WORKFLOW_RUN_INITIATOR_REQUIRED" });
      expect(agent.resumeWorkflowRun).not.toHaveBeenCalled();
    });
  });

  it("跨组织及跨 issuer 的管理员也不能操作运行，内联草稿不能绕过所属组织检查", async () => {
    const { service, agent } = setup();
    await runWithOrganizationAuthorization(identity(["operator"]), () => service.start({ workflowId: "workflow-a", mode: "draft" }));
    agent.startWorkflowRun.mockClear();
    for (const outsider of [identity(["admin"], "mallory", "org-b"), identity(["admin"], "mallory", "org-a", "other-issuer")]) {
      await runWithOrganizationAuthorization(outsider, async () => {
        await expect(service.get("run-a")).rejects.toMatchObject({ statusCode: 404 });
        await expect(service.cancel("run-a")).rejects.toMatchObject({ statusCode: 404 });
        await expect(service.resume("run-a", decision)).rejects.toMatchObject({ statusCode: 404 });
        const req = new IncomingMessage(new Socket());
        await expect(service.stream("run-a", req, new ServerResponse(req))).rejects.toMatchObject({ statusCode: 404 });
        await expect(service.start({ workflowId: "workflow-a", mode: "draft", draft: createTestDraft("workflow-a") })).rejects.toMatchObject({ statusCode: 404 });
      });
    }
    expect(agent.startWorkflowRun).not.toHaveBeenCalled();
    expect(agent.workflowRun).not.toHaveBeenCalled();
    expect(agent.cancelWorkflowRun).not.toHaveBeenCalled();
    expect(agent.resumeWorkflowRun).not.toHaveBeenCalled();
    expect(agent.workflowEventStream).not.toHaveBeenCalled();
  });

  it("缺少可信权限时索引与上游接口均拒绝；上游失败记录失败审计且不保存错误原文", async () => {
    const { service, agent, database } = setup();
    expect(() => service.persisted("run-a")).toThrowError(expect.objectContaining({ code: "PERMISSION_DENIED" }));
    expect(() => service.listAgentTests("agent-a")).toThrowError(expect.objectContaining({ code: "PERMISSION_DENIED" }));
    await expect(service.get("run-a")).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    agent.startWorkflowRun.mockRejectedValueOnce(new Error("upstream-credential-secret"));
    await runWithOrganizationAuthorization(identity(["operator"]), async () => {
      await expect(service.start({ workflowId: "workflow-a", mode: "draft" })).rejects.toThrow("upstream-credential-secret");
    });
    const rows = database.database.prepare("select phase, detail_json from organization_audit_events").all();
    expect(rows.map((row) => row.phase)).toEqual(["requested", "failed"]);
    expect(JSON.stringify(rows)).not.toContain("upstream-credential-secret");
  });

  it("上游返回其他运行时拒绝响应，不写入额外运行或改变发起人", async () => {
    const { service, agent, runs, snapshot } = setup();
    await runWithOrganizationAuthorization(identity(["operator"]), () => service.start({ workflowId: "workflow-a", mode: "draft" }));
    agent.workflowRun.mockResolvedValueOnce({ ok: true, status: 200, body: { ok: true, run: { ...snapshot, id: "unexpected-run" } } });
    await runWithOrganizationAuthorization(identity(["viewer"], "bob"), async () => {
      await expect(service.get("run-a")).rejects.toMatchObject({ statusCode: 502, code: "WORKFLOW_AGENT_RESPONSE_INVALID" });
      expect(runs.getRun("unexpected-run")).toBeNull();
      expect(runs.getInitiator("run-a")).toBe("alice");
    });
  });
});
