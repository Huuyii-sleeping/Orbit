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
import type { ProxyResult } from "../../../src/runtime-connection/agent-proxy.service.js";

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
    startWorkflowRun: vi.fn(async (command: Record<string, unknown>): Promise<ProxyResult> => {
      snapshot = { ...snapshot, id: String(command.run_id ?? snapshot.id) };
      return response();
    }),
    workflowRun: vi.fn(async (id: string, _signal?: AbortSignal): Promise<ProxyResult> => ({ ...response(), body: { ok: true, run: { ...snapshot, id } } })),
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

  it("分页继续查询时以可信组织和工作流为边界，不能通过传入其他组织的游标改变范围", async () => {
    const { service, runs, database, snapshot } = setup();
    const asAlpha = identity(["viewer"]);
    const asBeta = identity(["viewer"], "mallory", "org-b");
    const cursor = await runWithOrganizationAuthorization(asAlpha, async () => {
      runs.saveRun({ ...snapshot, id: "alpha-new" }, "alice");
      runs.saveRun({ ...snapshot, id: "alpha-old", createdAt: snapshot.createdAt - 1 }, "alice");
      return (await service.listPage(snapshot.workflowId, "1")).nextCursor;
    });
    expect(cursor).toBeTruthy();
    await runWithOrganizationAuthorization(asBeta, async () => {
      await expect(service.listPage(snapshot.workflowId, "1", cursor)).rejects.toMatchObject({ statusCode: 404 });
      new SqliteSopsRepository(database).createDraft(createTestDraft(snapshot.workflowId));
      runs.saveRun({ ...snapshot, id: "beta-old", createdAt: snapshot.createdAt - 1 }, "mallory");
      expect(await service.listPage(snapshot.workflowId, "1", cursor)).toEqual({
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

  it("刷新历史修复漏收的终态，保持可信发起人，并让同一组织的并发刷新共用查询", async () => {
    const { service, runs, agent, snapshot } = setup();
    await runWithOrganizationAuthorization(identity(["viewer"]), async () => {
      const queued = { ...snapshot, status: "running" as const, waiting: undefined };
      runs.saveRun(queued, "operator");
      runs.saveRun({ ...queued, id: "other-workflow-run", workflowId: "other-workflow" });
      runs.saveRun({ ...queued, id: "already-finished", status: "cancelled", finishedAt: Date.now() });
      agent.workflowRun.mockResolvedValueOnce({
        ok: true, status: 200, body: { ok: true, run: { ...queued, status: "succeeded", finishedAt: Date.now(), output: { text: "private" } } },
      });
      const pages = await Promise.all([service.listPage(queued.workflowId, "10"), service.listPage(queued.workflowId, "10")]);
      expect(agent.workflowRun).toHaveBeenCalledTimes(1);
      expect(agent.workflowRun).toHaveBeenCalledWith(queued.id, expect.any(AbortSignal));
      for (const page of pages) {
        const repaired = page.items.find((item) => item.id === queued.id);
        expect(repaired).toMatchObject({ status: "succeeded", initiatedBy: "operator" });
        expect(repaired).not.toHaveProperty("output");
      }
      expect(runs.getRun(queued.id)).toMatchObject({ status: "succeeded", output: { text: "private" } });
      await service.listPage(queued.workflowId, "10");
      expect(agent.workflowRun).toHaveBeenCalledTimes(1);
    });
  });

  it("Agent 不可用、运行缺失或快照归属不符时保留列表并明确提示", async () => {
    const { service, runs, agent, snapshot } = setup();
    await runWithOrganizationAuthorization(identity(["viewer"]), async () => {
      runs.saveRun(snapshot, "alice");
      const list = () => service.listPage(snapshot.workflowId, "10");
      for (const result of [
        { ok: false as const, status: 504, body: { error: { code: "AGENT_UPSTREAM_TIMEOUT" } } },
        { ok: true as const, status: 404, body: { ok: false, error: { code: "WORKFLOW_RUN_NOT_FOUND" } } },
        { ok: true as const, status: 200, body: { ok: true, run: { ...snapshot, workflowId: "other", status: "succeeded" } } },
      ]) {
        agent.workflowRun.mockResolvedValueOnce(result);
        if (!result.ok) agent.workflowRun.mockResolvedValueOnce(result);
        const page = await list();
        expect(page).toEqual({ items: [expect.objectContaining({ id: snapshot.id, status: "waiting" })], statusRefreshIncomplete: true });
        expect(runs.getRun(snapshot.id)?.status).toBe("waiting");
      }
    });
  });

  it("状态核对遇到传输失败只退避一次，Agent 恢复后写回原运行", async () => {
    const { service, runs, agent, snapshot } = setup();
    await runWithOrganizationAuthorization(identity(["viewer"]), async () => {
      runs.saveRun(snapshot, "alice");
      agent.workflowRun
        .mockResolvedValueOnce({ ok: false, status: 502, body: { error: { code: "AGENT_UPSTREAM_UNAVAILABLE" } } })
        .mockResolvedValueOnce({ ok: true, status: 200, body: { ok: true, run: { ...snapshot, status: "succeeded" } } });
      expect(await service.listPage(snapshot.workflowId)).toEqual({
        items: [expect.objectContaining({ id: snapshot.id, status: "succeeded" })],
      });
      expect(agent.workflowRun).toHaveBeenCalledTimes(2);
      expect(agent.startWorkflowRun).not.toHaveBeenCalled();
    });
  });

  it("运行历史可以跨过同一时间戳翻页，状态变化和游标记录删除后仍可继续查询", async () => {
    const { service, runs, database, snapshot } = setup();
    await runWithOrganizationAuthorization(identity(["viewer"]), async () => {
      const createdAt = snapshot.createdAt;
      runs.saveRun({ ...snapshot, id: "pending", createdAt: createdAt - 1 }, "alice");
      for (let index = 0; index < 12; index++) {
        runs.saveRun({ ...snapshot, id: `done-${String(index).padStart(2, "0")}`, status: "succeeded", createdAt }, "alice");
      }
      const page = await service.listPage("workflow-a", "10");
      expect(page.items.map(({ id }) => id)).toEqual([
        "pending", "done-11", "done-10", "done-09", "done-08", "done-07", "done-06", "done-05", "done-04", "done-03",
      ]);
      expect(page.nextCursor).toBeTruthy();
      runs.saveRun({ ...snapshot, id: "pending", status: "succeeded", finishedAt: createdAt });
      runs.saveRun({ ...snapshot, id: "new", createdAt: createdAt + 1 });
      database.database.prepare("delete from workflow_runs where id = ?").run("done-03");
      expect(await service.listPage("workflow-a", "10", page.nextCursor)).toEqual({
        items: ["done-02", "done-01", "done-00", "pending"].map((id) => expect.objectContaining({ id })),
      });
      for (const [limit, cursor] of [["0", undefined], ["101", undefined], [["10"], undefined], [undefined, ""], [undefined, "invalid"]]) {
        await expect(service.listPage("workflow-a", limit, cursor)).rejects.toMatchObject({ statusCode: 400 });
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
      const { id } = await service.start({ workflowId: "workflow-a", mode: "draft" });
      expect(runs.getInitiator(id)).toBe("alice");
      runs.saveRun({ ...snapshot, id }, "forged-bob");
      expect(runs.getInitiator(id)).toBe("alice");
      expect(() => database.database.prepare("update workflow_runs set initiated_by = 'bob' where id = ?").run(id)).toThrow(/immutable/);
      await expect(service.resume(id, decision)).rejects.toMatchObject({ statusCode: 403, code: "WORKFLOW_SELF_APPROVAL_FORBIDDEN" });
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
    const { id } = await runWithOrganizationAuthorization(identity(["operator"]), () => service.start({ workflowId: "workflow-a", mode: "draft" }));
    await runWithOrganizationAuthorization(identity(["approver"], "bob"), async () => {
      await expect(service.resume(id, decision)).resolves.toMatchObject({ status: "succeeded" });
      await expect(service.resume(id, decision)).resolves.toMatchObject({ status: "succeeded" });
      expect(runs.getInitiator(id)).toBe("alice");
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

  it("Agent 已接受但写回索引失败后，保留可查询的运行与可信发起人", async () => {
    const { service, runs, agent, database, snapshot } = setup();
    await runWithOrganizationAuthorization(identity(["operator"]), async () => {
      database.database.exec(`create trigger reject_confirmation before update on workflow_runs
        when old.status = 'queued' begin select raise(abort, 'confirmation unavailable'); end`);
      await expect(service.start({ workflowId: snapshot.workflowId, mode: "draft" })).rejects.toMatchObject({
        statusCode: 500, code: "WORKFLOW_START_UNCONFIRMED", metadata: { runId: expect.any(String) },
      });
      const id = String(agent.startWorkflowRun.mock.calls[0]![0].run_id);
      expect(runs.getRun(id)).toMatchObject({ status: "queued" });
      expect(runs.getInitiator(id)).toBe("alice");
      database.database.exec("drop trigger reject_confirmation");
      const page = await service.listPage(snapshot.workflowId, "10");
      expect(page.items).toMatchObject([{ id, status: "waiting", initiatedBy: "alice" }]);
      expect(agent.startWorkflowRun).toHaveBeenCalledTimes(1);
    });
  });

  it("明确的额度拒绝清除启动预留，结果不确定时保留记录以供核实", async () => {
    const { service, runs, agent, snapshot } = setup();
    await runWithOrganizationAuthorization(identity(["operator"]), async () => {
      agent.startWorkflowRun.mockResolvedValueOnce({ ok: true, status: 429, body: { ok: false, error: { code: "WORKFLOW_CONCURRENCY_LIMIT" } } });
      const start = () => service.start({ workflowId: snapshot.workflowId, mode: "draft" });
      await expect(start()).rejects.toMatchObject({ statusCode: 429 });
      expect(service.list(snapshot.workflowId)).toEqual([]);
      agent.startWorkflowRun.mockResolvedValueOnce({ ok: false, status: 504, body: { ok: false, error: { code: "AGENT_UPSTREAM_TIMEOUT" } } });
      await expect(start()).rejects.toMatchObject({ statusCode: 504, code: "WORKFLOW_START_UNCONFIRMED" });
      const id = String(agent.startWorkflowRun.mock.calls[1]![0].run_id);
      expect(runs.getRun(id)).toMatchObject({ status: "queued" });
      expect(runs.getInitiator(id)).toBe("alice");
      agent.workflowRun.mockResolvedValueOnce({ ok: true, status: 404, body: { ok: false, error: { code: "WORKFLOW_RUN_NOT_FOUND" } } });
      expect(await service.get(id)).toMatchObject({ id, status: "queued", error: { code: "WORKFLOW_START_UNCONFIRMED" } });
      expect(agent.startWorkflowRun).toHaveBeenCalledTimes(2);
    });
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
    const { id } = await runWithOrganizationAuthorization(identity(["operator"]), () => service.start({ workflowId: "workflow-a", mode: "draft" }));
    agent.startWorkflowRun.mockClear();
    for (const outsider of [identity(["admin"], "mallory", "org-b"), identity(["admin"], "mallory", "org-a", "other-issuer")]) {
      await runWithOrganizationAuthorization(outsider, async () => {
        await expect(service.get(id)).rejects.toMatchObject({ statusCode: 404 });
        await expect(service.cancel(id)).rejects.toMatchObject({ statusCode: 404 });
        await expect(service.resume(id, decision)).rejects.toMatchObject({ statusCode: 404 });
        const req = new IncomingMessage(new Socket());
        await expect(service.stream(id, req, new ServerResponse(req))).rejects.toMatchObject({ statusCode: 404 });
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
      await expect(service.start({ workflowId: "workflow-a", mode: "draft" })).rejects.toMatchObject({ code: "WORKFLOW_START_UNCONFIRMED" });
    });
    const rows = database.database.prepare("select phase, detail_json from organization_audit_events").all();
    expect(rows.map((row) => row.phase)).toEqual(["requested", "failed"]);
    expect(JSON.stringify(rows)).not.toContain("upstream-credential-secret");
  });

  it("上游返回其他运行时拒绝响应，不写入额外运行或改变发起人", async () => {
    const { service, agent, runs, snapshot } = setup();
    const { id } = await runWithOrganizationAuthorization(identity(["operator"]), () => service.start({ workflowId: "workflow-a", mode: "draft" }));
    agent.workflowRun.mockResolvedValueOnce({ ok: true, status: 200, body: { ok: true, run: { ...snapshot, id: "unexpected-run" } } });
    await runWithOrganizationAuthorization(identity(["viewer"], "bob"), async () => {
      await expect(service.get(id)).rejects.toMatchObject({ statusCode: 502, code: "WORKFLOW_AGENT_RESPONSE_INVALID" });
      expect(runs.getRun("unexpected-run")).toBeNull();
      expect(runs.getInitiator(id)).toBe("alice");
    });
  });
});
