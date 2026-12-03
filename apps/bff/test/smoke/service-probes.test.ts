import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBffHttpServer } from "../../src/server.js";
import { cleanupFixture, listenHttp, startAgentProcess, stopAgent } from "../helpers/workflow-http-fixture.js";

const token = "service-probe-test-token-0123456789abcdef";
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(() => cleanupFixture(cleanup));

async function startBff(agentBaseUrl: string, workflowAccess: "disabled" | "restricted") {
  const root = await mkdtemp(join(tmpdir(), "orbit-bff-probes-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const server = await createBffHttpServer({
    agentBaseUrl,
    agentServiceToken: token,
    filePath: join(root, "business.json"),
    skillDataRoot: join(root, "skills"),
    sopDataRoot: join(root, "sops"),
    identity: {
      mode: "saas",
      baseURL: "http://127.0.0.1",
      issuerBaseURL: "http://127.0.0.1:1",
      jwksURL: "http://127.0.0.1:1/jwks",
      clientID: "orbit-web",
      clientSecret: "fixture",
      sessionSecret: "ab".repeat(32),
      sessionStorePath: join(root, "sessions", "bff.sqlite"),
      workflowAccess,
    },
  });
  cleanup.push(() => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  }));
  return listenHttp(server);
}

describe("服务探针", () => {
  it("受限工作流启用时，Agent 退出只使 BFF 就绪失败，重启后重新就绪", async () => {
    const root = await mkdtemp(join(tmpdir(), "orbit-agent-probes-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const agent = await startAgentProcess(root, token);
    cleanup.push(() => stopAgent(agent.child));
    const base = await startBff(agent.baseURL, "restricted");
    expect((await fetch(`${agent.baseURL}/ready`)).status).toBe(401);
    expect((await fetch(`${agent.baseURL}/ready`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await fetch(`${base}/api/readyz`)).status).toBe(200);
    await stopAgent(agent.child);
    const liveness = await fetch(`${base}/api/healthz`);
    expect(liveness.status).toBe(200);
    expect(await liveness.json()).toEqual({ ok: true });
    const readiness = await fetch(`${base}/api/readyz`);
    expect(readiness.status).toBe(503);
    expect(readiness.headers.get("cache-control")).toBe("no-store");
    expect(readiness.headers.get("access-control-allow-origin")).toBeNull();
    expect(await readiness.json()).toEqual({ ok: false, ready: false });

    const restarted = await startAgentProcess(root, token, Number(new URL(agent.baseURL).port));
    cleanup.push(() => stopAgent(restarted.child));
    expect((await fetch(`${base}/api/readyz`)).status).toBe(200);
  }, 25_000);

  it("仅开放身份时，就绪检查不请求 Agent 或 IdP", async () => {
    const base = await startBff("http://127.0.0.1:1", "disabled");
    const response = await fetch(`${base}/api/readyz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ready: true });
  });

  it("Agent 无响应时能及时返回 503", async () => {
    let upstreamRequests = 0;
    const upstream = createServer(() => { upstreamRequests++; });
    cleanup.push(() => new Promise<void>((resolve) => {
      upstream.closeAllConnections();
      upstream.close(() => resolve());
    }));
    const base = await startBff(await listenHttp(upstream), "restricted");
    const responses = await Promise.all([1, 2].map(() =>
      fetch(`${base}/api/readyz`, { signal: AbortSignal.timeout(3_500) })));
    for (const response of responses) {
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ ok: false, ready: false });
    }
    expect(upstreamRequests).toBe(1);
  });
});
