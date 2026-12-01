import { request } from "node:https";
import { runServer } from "../../src/entrypoints/server.js";
import { createMastraAgentService } from "../../src/bootstrap/mastra-service.js";
import { createAgentAppRuntime } from "../../src/bootstrap/app-runtime.js";
import { AgentHost } from "../../src/host/agent-host.js";
import { OrganizationWorkflowModelResolver } from "../../src/mastra/models/organization-model-resolver.js";
import { ModelInvocationClient } from "../../src/services/model-invocation-client.js";
import { OrganizationModelKeyReader } from "../../src/services/organization-model-key-reader.js";
import { createModelEgressProxy } from "../../src/services/model-egress-proxy.js";

/** 独立 Agent 测试进程：只把供应商连接重定向到隔离 HTTPS 协议 fixture，不提供生产绕过开关。 */
export async function runSaasModelFixture(port = 0) {
  const { MODEL_CONTROL_BASE_URL, AGENT_SERVICE_TOKEN, OPENBAO_ADDR, OPENBAO_MODEL_MOUNT, OPENBAO_EXECUTOR_TOKEN_FILE, ORBIT_FIXTURE_MODEL_ORIGIN } = process.env;
  if (!MODEL_CONTROL_BASE_URL || !AGENT_SERVICE_TOKEN || !OPENBAO_ADDR || !OPENBAO_MODEL_MOUNT || !OPENBAO_EXECUTOR_TOKEN_FILE || !ORBIT_FIXTURE_MODEL_ORIGIN) throw new Error("Missing isolated M2 fixture configuration");
  if (new URL(ORBIT_FIXTURE_MODEL_ORIGIN).hostname !== "127.0.0.1" || !ORBIT_FIXTURE_MODEL_ORIGIN.startsWith("https:")) throw new Error("M2 fixture provider must use loopback HTTPS");
  const resolver = new OrganizationWorkflowModelResolver({
    control: new ModelInvocationClient(MODEL_CONTROL_BASE_URL, AGENT_SERVICE_TOKEN),
    keys: new OrganizationModelKeyReader({ baseURL: OPENBAO_ADDR, mount: OPENBAO_MODEL_MOUNT, tokenFile: OPENBAO_EXECUTOR_TOKEN_FILE }),
    timeoutMs: process.env.ORBIT_CHAT_SMOKE === "1" ? 8_000 : 2_000,
    proxy: (input) => createModelEgressProxy({ ...input, transport: {
      request: (url, options) => request(new URL(`${url.pathname}${url.search}`, ORBIT_FIXTURE_MODEL_ORIGIN), options), close: () => {},
    } }),
  });
  const host = new AgentHost(); await host.initialize();
  const service = await createMastraAgentService(createAgentAppRuntime({ model: "unset-model" }), host, { organizationModels: resolver });
  return runServer({ service, port, mode: "saas" });
}
