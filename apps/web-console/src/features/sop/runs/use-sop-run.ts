import { getErrorMessage } from "../../../lib/errors/error-factory";
import { useCallback, useEffect, useRef, useState } from "react";
import { isTerminalWorkflowRunStatus, type WorkflowDraft, type WorkflowRunMode, type WorkflowRunSnapshot, type WorkflowRuntimeEvent, type WorkflowVersion } from "@orbit/workflow-core";
import { cancelWorkflowRun, createWorkflowRunEventStream, fetchSopVersions, fetchSopVersion, fetchWorkflowRunDefinition, fetchWorkflowRun, fetchWorkflowRuns, resumeWorkflowRun, startWorkflowRun, type SopVersionSummary } from "../../../api/index";
import { appendWorkflowRuntimeEvent, applyWorkflowRuntimeEvent } from "./run-state";

export type SopRunPhase = "idle" | "preparing" | "starting" | "running" | "terminal" | "error";

function versionDraft(version: WorkflowVersion): WorkflowDraft {
  return { schemaVersion: version.schemaVersion, id: version.workflowId,
    name: String(version.metadata?.name ?? `v${version.version}`), summary: String(version.metadata?.summary ?? ""),
    revision: version.version, createdAt: version.createdAt, updatedAt: version.createdAt,
    nodes: version.nodes, edges: version.edges, metadata: version.metadata };
}

/** SOP 运行控制：服务端历史、SSE 与查询共同观察同一个 Runtime run。 */
export function useSopRun(input: {
  draft: () => WorkflowDraft;
  onEvent: (event: WorkflowRuntimeEvent) => void;
  onReset: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<WorkflowRunMode>("draft");
  const [phase, setPhase] = useState<SopRunPhase>("idle");
  const [run, setRun] = useState<WorkflowRunSnapshot | null>(null);
  const [events, setEvents] = useState<WorkflowRuntimeEvent[]>([]);
  const [versions, setVersions] = useState<SopVersionSummary[]>([]);
  const [definition, setDefinition] = useState<WorkflowDraft | null>(null);
  const [versionId, setVersionId] = useState("");
  const [history, setHistory] = useState<WorkflowRunSnapshot[]>([]);
  const [message, setMessage] = useState("");
  const [decisionPending, setDecisionPending] = useState(false);
  const terminalRun = useRef<WorkflowRunSnapshot>();
  const generation = useRef(0);
  const callbacks = useRef(input);
  callbacks.current = input;
  const workflowId = input.draft().id;

  useEffect(() => {
    let disposed = false;
    void fetchWorkflowRuns(workflowId).then((items) => {
      if (!disposed) setHistory(items);
    }).catch((error) => { if (!disposed) setMessage(getErrorMessage(error)); });
    return () => { disposed = true; };
  }, [workflowId]);

  const runId = run?.id;
  useEffect(() => {
    if (!runId) return;
    let disposed = false;
    let fetching = false;
    const epoch = generation.current;
    async function refresh() {
      if (fetching || disposed) return;
      fetching = true;
      try {
        const snapshot = await fetchWorkflowRun(runId!);
        if (disposed || epoch !== generation.current) return;
        if (terminalRun.current?.id === runId && !isTerminalWorkflowRunStatus(snapshot.status)) return;
        if (isTerminalWorkflowRunStatus(snapshot.status)) terminalRun.current = snapshot;
        setRun(snapshot);
        setPhase(isTerminalWorkflowRunStatus(snapshot.status) ? "terminal" : "running");
        if (isTerminalWorkflowRunStatus(snapshot.status)) { clearInterval(timer); }
      } catch (error) {
        if (!disposed && epoch === generation.current) setMessage(getErrorMessage(error));
      } finally { fetching = false; }
    }
    const stream = createWorkflowRunEventStream({
      runId,
      onEvent: (event) => {
        if (disposed || epoch !== generation.current) return;
        setEvents((current) => appendWorkflowRuntimeEvent(current, event));
        if (terminalRun.current?.id === runId && event.type === "node.status") {
          // 历史日志保留全部状态，画布只恢复与权威终态一致的节点标记。
          if (terminalRun.current.nodeRuns[event.nodeId]?.status === event.status) callbacks.current.onEvent(event);
          return;
        }
        if (terminalRun.current?.id === runId && (event.type === "run.status" || event.type === "run.waiting")) return;
        setRun((current) => current?.id === runId ? applyWorkflowRuntimeEvent(current, event) : current);
        callbacks.current.onEvent(event);
      },
      onError: () => { if (!disposed) setMessage("事件流正在重连，运行状态会继续通过查询更新。"); },
      onTerminal: () => { void refresh(); },
    });
    const timer = setInterval(() => { void refresh(); }, 1500);
    void refresh();
    return () => { disposed = true; stream.close(); clearInterval(timer); };
  }, [runId]);

  useEffect(() => {
    if (run) setHistory((items) => [run, ...items.filter((item) => item.id !== run.id)].sort((a, b) => b.createdAt - a.createdAt).slice(0, 10));
  }, [run]);

  const prepare = useCallback(async (nextMode: WorkflowRunMode) => {
    const epoch = ++generation.current;
    input.onReset();
    setOpen(true); setMode(nextMode); setRun(null); setEvents([]); setMessage(""); setDecisionPending(false);
    setDefinition(nextMode === "production" ? null : input.draft());
    setVersionId("");
    if (nextMode !== "production") { setPhase("idle"); return; }
    setPhase("preparing");
    try {
      const items = await fetchSopVersions(input.draft().id);
      if (epoch !== generation.current) return;
      setVersions(items);
      const first = items[0];
      if (first) {
        const version = await fetchSopVersion(input.draft().id, first.id);
        if (epoch !== generation.current) return;
        setVersionId(first.id);
        setDefinition(versionDraft(version));
      }
      setPhase("idle");
    } catch (error) {
      if (epoch !== generation.current) return;
      setPhase("error"); setMessage(getErrorMessage(error));
    }
  }, [input]);

  const selectVersion = useCallback(async (id: string) => {
    const epoch = ++generation.current;
    input.onReset(); setRun(null); setEvents([]); setMessage(""); setDefinition(null); setVersionId(id);
    if (!id) { setPhase("idle"); return; }
    setPhase("preparing");
    try {
      const version = await fetchSopVersion(workflowId, id);
      if (epoch !== generation.current) return;
      setDefinition(versionDraft(version)); setPhase("idle");
    } catch (error) {
      if (epoch !== generation.current) return;
      setPhase("error"); setMessage(getErrorMessage(error));
    }
  }, [input, workflowId]);

  const start = useCallback(async (options: { inputs: Record<string, unknown>; nodeInputs: Record<string, unknown>; targetNodeId?: string; versionId?: string }) => {
    const epoch = ++generation.current;
    input.onReset(); setRun(null); setEvents([]); setMessage(""); setDecisionPending(false); setPhase("starting");
    try {
      // 始终执行只读预览中的定义；返回编辑后需重新准备草稿运行。
      const draft = definition;
      if (!draft) throw new Error("缺少本次运行的流程快照，请重新选择运行方式。");
      setDefinition(draft);
      const started = await startWorkflowRun({ workflowId: draft.id, mode, versionId: options.versionId, draft: mode === "production" ? undefined : draft, inputs: options.inputs, targetNodeId: options.targetNodeId, nodeInputs: options.nodeInputs });
      if (epoch !== generation.current) return;
      setRun(started); setPhase(isTerminalWorkflowRunStatus(started.status) ? "terminal" : "running");
    } catch (error) {
      if (epoch !== generation.current) return;
      setPhase("error"); setMessage(getErrorMessage(error));
    }
  }, [input, mode, definition]);

  const selectHistory = useCallback(async (id: string) => {
    const epoch = ++generation.current;
    input.onReset(); setRun(null); setDefinition(null); setEvents([]); setMessage(""); setDecisionPending(false); setPhase("preparing");
    try {
      const snapshot = await fetchWorkflowRun(id);
      const savedDefinition = await fetchWorkflowRunDefinition(id);
      const published = snapshot.mode === "production" ? await fetchSopVersions(snapshot.workflowId) : undefined;
      if (epoch !== generation.current) return;
      if (published) setVersions(published);
      setDefinition(savedDefinition); setVersionId(snapshot.versionId ?? "");
      if (!savedDefinition) setMessage("这条旧记录没有流程快照，仅显示运行结果；请重新打开草稿或选择发布版本后运行。");
      if (isTerminalWorkflowRunStatus(snapshot.status)) terminalRun.current = snapshot;
      setMode(snapshot.mode); setRun(snapshot); setPhase(isTerminalWorkflowRunStatus(snapshot.status) ? "terminal" : "running");
    } catch (error) {
      if (epoch !== generation.current) return;
      setPhase("error"); setMessage(getErrorMessage(error));
    }
  }, [input]);

  const cancel = useCallback(async () => {
    if (!run) return;
    const epoch = generation.current;
    try {
      const snapshot = await cancelWorkflowRun(run.id);
      if (epoch !== generation.current) return;
      if (isTerminalWorkflowRunStatus(snapshot.status)) terminalRun.current = snapshot;
      setRun(snapshot); setPhase(isTerminalWorkflowRunStatus(snapshot.status) ? "terminal" : "running"); setMessage("");
    } catch (error) { if (epoch === generation.current) setMessage(getErrorMessage(error)); }
  }, [run]);

  const resume = useCallback(async (decision: { interruptId: string; action: "approve" | "reject"; data: Record<string, unknown>; idempotencyKey: string }) => {
    if (!run || run.status !== "waiting") return;
    const waiting = run.waiting?.waiting;
    if (!waiting || (waiting.interruptId !== decision.interruptId && waiting.approvalRequestId !== decision.interruptId)) { setMessage("当前决定不属于正在查看的 Workflow run。"); return; }
    const epoch = generation.current;
    setDecisionPending(true); setMessage("正在恢复运行…");
    try {
      const snapshot = await resumeWorkflowRun(run.id, decision);
      if (epoch !== generation.current) return;
      if (isTerminalWorkflowRunStatus(snapshot.status)) terminalRun.current = snapshot;
      setRun(snapshot); setPhase(isTerminalWorkflowRunStatus(snapshot.status) ? "terminal" : "running"); setMessage("");
    } catch (error) { if (epoch === generation.current) setMessage(getErrorMessage(error)); }
    finally { if (epoch === generation.current) setDecisionPending(false); }
  }, [run]);

  return { open, mode, phase, run, events, versions, versionId, selectVersion, definition, history, message, decisionPending, prepare, start, cancel, resume, selectHistory, close: () => setOpen(false), show: () => setOpen(true) };
}
