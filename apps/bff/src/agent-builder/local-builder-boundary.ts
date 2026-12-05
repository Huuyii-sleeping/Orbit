import type { IncomingMessage, ServerResponse } from "node:http";
import { errorPayload, writeJson } from "../http/http-utils.js";

const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** 本地搭建无登录态，拒绝外部页面读取设计或触发模型调用。SaaS 使用独立租户边界。 */
export function localBuilderBoundary(req: IncomingMessage, res: ServerResponse, next: () => void) {
  let localHost = false;
  try { localHost = loopback.has(new URL(`http://${req.headers.host}`).hostname); } catch { /* 无效 Host 明确拒绝。 */ }
  let local = !req.headers.origin;
  if (req.headers.origin) {
    try {
      const origin = new URL(req.headers.origin);
      local = ["http:", "https:"].includes(origin.protocol) && loopback.has(origin.hostname);
    } catch { local = false; }
  }
  if (!localHost || !local || req.headers["sec-fetch-site"] === "cross-site") {
    writeJson(res, 403, errorPayload("CROSS_ORIGIN_REQUEST", "Local workbench origin is required"));
    return;
  }
  next();
}
