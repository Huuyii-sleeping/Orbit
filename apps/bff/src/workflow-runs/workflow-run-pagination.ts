import { WorkflowRunControlError } from "./workflow-runs.errors.js";

/** 未完成优先、创建时间和运行 ID 倒序组成的翻页位置。 */
export type WorkflowRunActivityPosition = { terminal: 0 | 1; createdAt: number; id: string };

/** 将 HTTP 查询参数解析为有界页大小与 SQLite 排序位置。 */
export function parseWorkflowRunPagination(limit: unknown, cursor: unknown) {
  if (limit !== undefined && (typeof limit !== "string" || !/^(?:[1-9][0-9]?|100)$/.test(limit))) {
    throw new WorkflowRunControlError(400, "WORKFLOW_RUN_INVALID", "运行记录每页条数必须为 1 到 100。");
  }
  const pageSize = limit === undefined ? 10 : Number(limit);
  if (cursor === undefined) return { pageSize };
  if (typeof cursor === "string" && /^[A-Za-z0-9_-]{1,8192}$/.test(cursor)) {
    const decoded = Buffer.from(cursor, "base64url");
    const fields = decoded.toString("utf8");
    const match = /^([01]):(-?\d+):([\s\S]+)$/.exec(fields);
    if (decoded.toString("base64url") === cursor && match && Number.isSafeInteger(Number(match[2]))) {
      const after: WorkflowRunActivityPosition = {
        terminal: match[1] === "1" ? 1 : 0,
        createdAt: Number(match[2]),
        id: match[3]!,
      };
      return { pageSize, after };
    }
  }
  throw new WorkflowRunControlError(400, "WORKFLOW_RUN_INVALID", "运行记录分页游标无效。");
}

/** 只编码排序值，游标不会改变查询的组织或工作流范围。 */
export function workflowRunActivityCursor({ terminal, createdAt, id }: WorkflowRunActivityPosition) {
  return Buffer.from(`${terminal}:${createdAt}:${id}`, "utf8").toString("base64url");
}
