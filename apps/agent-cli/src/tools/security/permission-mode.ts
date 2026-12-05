import { env } from "node:process";

/** Agent 工具执行的进程级权限模式。 */
export type ToolPermissionMode = "default" | "accept-edits" | "plan";

const configured = env.AGENT_PERMISSION_MODE?.trim();
let mode: ToolPermissionMode = configured === "accept-edits" || configured === "plan" ? configured : "default";

const PLAN_BLOCKED_TOOLS = new Set([
  "bash",
  "background_run",
  "delivery_validate",
  "edit_file",
  "write_file",
  "worktree_closeout",
  "worktree_create",
  "worktree_enter",
  "worktree_keep",
  "worktree_remove",
  "worktree_run",
  "subagent_close",
  "subagent_send",
  "subagent_spawn",
  "task_claim",
  "team_mark_inbox_read",
]);

/** 返回工具执行使用的当前模式。 */
export function getToolPermissionMode(): ToolPermissionMode {
  return mode;
}

/** 在隔离测试或宿主装配时设置权限模式。 */
export function setToolPermissionMode(next: ToolPermissionMode): void {
  mode = next;
}

/** 模式没有覆盖该工具时，交由标准安全策略处理。 */
export function applyToolPermissionMode(toolName: string): { ok: true } | { ok: false; blocked: string } | null {
  if (mode === "accept-edits" && (toolName === "write_file" || toolName === "edit_file")) {
    return { ok: true };
  }
  if (mode === "plan" && (PLAN_BLOCKED_TOOLS.has(toolName) || toolName.startsWith("mcp__"))) {
    return { ok: false, blocked: `blocked by permission mode: ${mode} does not allow ${toolName}` };
  }
  return null;
}
