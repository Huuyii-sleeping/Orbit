import { Router, type Express } from "express";
import { requireServiceTenant } from "@orbit/service-auth";
import type { OrganizationChatService } from "../../services/organization-chat-service.js";
import { OrganizationChatError } from "../../services/session-access-client.js";
import { writeJson } from "../http.js";
import { setTimeout as delay } from "node:timers/promises";

/** 服务鉴权和租户中间件之后的薄路由；组织会话与旧本机 /sessions 完全分开。 */
export function mountOrganizationChatHttp(app: Express, service: OrganizationChatService) {
  const router = Router();
  router.use((_req, _res, next) => { requireServiceTenant(); next(); });
  const respond = async (res: Parameters<typeof writeJson>[0], operation: () => unknown, status = 200) => {
    try { writeJson(res, status, { ok: true, data: await operation() }); }
    catch (error) {
      writeJson(res, error instanceof OrganizationChatError ? error.statusCode : 503, { ok: false,
        error: { code: error instanceof OrganizationChatError ? error.code : "SESSION_RUNTIME_UNAVAILABLE", message: "Session operation failed" } });
    }
  };
  router.post("/:id/messages", (req, res) => respond(res, () => service.send(String(req.params.id), req.body), 202));
  router.post("/:id/compact", (req, res) => respond(res, () => service.compact(String(req.params.id), req.body), 202));
  router.get("/:id/history", (req, res) => respond(res, () => service.history(String(req.params.id))));
  router.get("/:id/runs/:runId", (req, res) => respond(res, () => service.getRun(String(req.params.id), String(req.params.runId))));
  router.get("/:id/runs/:runId/events", async (req, res) => {
    if (req.query.stream !== "true") return respond(res, () => service.events(String(req.params.id), String(req.params.runId), Number(req.query.cursor ?? 0)));
    const controller = new AbortController(); const close = () => controller.abort(); res.once("close", close);
    try {
      let cursor = Number(req.query.cursor ?? 0);
      while (!controller.signal.aborted) {
        const events = await service.events(String(req.params.id), String(req.params.runId), cursor);
        if (!res.headersSent) { res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" }); res.flushHeaders(); }
        for (const event of events) {
          if (controller.signal.aborted) return;
          res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`); cursor = event.id;
          if (event.type === "run.final") { res.end(); return; }
        }
        if (!events.length) {
          const run = await service.getRun(String(req.params.id), String(req.params.runId));
          if (["succeeded", "failed", "cancelled"].includes(run.status)) { res.end(); return; }
          res.write(": keepalive\n\n");
        }
        await delay(1000, undefined, { signal: controller.signal });
      }
    } catch (error) { if (res.headersSent || controller.signal.aborted) res.destroy(); else await respond(res, () => { throw error; }); }
    finally { res.off("close", close); controller.abort(); }
  });
  router.post("/:id/runs/:runId/cancel", (req, res) => respond(res, () => service.cancel(String(req.params.id), String(req.params.runId))));
  router.delete("/:id", (req, res) => respond(res, async () => { await service.purge(String(req.params.id)); return {}; }));
  app.use("/organization-chat", router);
}
