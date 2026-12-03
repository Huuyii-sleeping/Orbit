import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import { HealthController } from "../../../../src/nest/events-health/health.controller.js";
import { OrbitShutdownService } from "../../../../src/nest/orbit-shutdown.service.js";

it("停机期间就绪返回 503，存活与就绪状态独立", async () => {
  const runtimeInfo = vi.fn(async () => ({ mode: "mastra-only" }));
  const shutdown = new OrbitShutdownService();
  const controller = new HealthController({ runtimeInfo, bridgeManifest: vi.fn() }, shutdown);
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  shutdown.beforeApplicationShutdown();

  await controller.ready(response);

  expect(response.statusCode).toBe(503);
  expect(response.getHeader("cache-control")).toBe("no-store");
  expect(runtimeInfo).not.toHaveBeenCalled();
  await expect(controller.health()).resolves.toMatchObject({ ok: true });
});
