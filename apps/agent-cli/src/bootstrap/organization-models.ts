import { resolveAgentServiceToken } from "@orbit/service-auth";
import { OrganizationModelKeyReader } from "../services/organization-model-key-reader.js";
import { ModelInvocationClient } from "../services/model-invocation-client.js";
import { OrganizationWorkflowModelResolver } from "../mastra/models/organization-model-resolver.js";

/** 独立执行端身份；显式启用但配置不完整时启动失败，不能退回本机模型目录。 */
export function createOrganizationModelResolver(env: NodeJS.ProcessEnv = process.env) {
  const access = env.AGENT_SAAS_MODEL_ACCESS ?? "disabled";
  if (access !== "disabled" && access !== "restricted") throw new Error("AGENT_SAAS_MODEL_ACCESS must be disabled or restricted");
  if (access === "disabled") return undefined;
  const { MODEL_CONTROL_BASE_URL, OPENBAO_ADDR, OPENBAO_MODEL_MOUNT, OPENBAO_EXECUTOR_TOKEN_FILE } = env;
  const token = resolveAgentServiceToken({}, env);
  if (!MODEL_CONTROL_BASE_URL || !OPENBAO_ADDR || !OPENBAO_MODEL_MOUNT || !OPENBAO_EXECUTOR_TOKEN_FILE || !token) throw new Error("Organization model runtime configuration is incomplete");
  try {
    const url = new URL(MODEL_CONTROL_BASE_URL);
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/"
      || (url.protocol !== "https:" && !(env.NODE_ENV !== "production" && url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)))) throw new Error();
  } catch { throw new Error("MODEL_CONTROL_BASE_URL must be a trusted HTTPS origin"); }
  return new OrganizationWorkflowModelResolver({ control: new ModelInvocationClient(MODEL_CONTROL_BASE_URL, token),
    keys: new OrganizationModelKeyReader({ baseURL: OPENBAO_ADDR, mount: OPENBAO_MODEL_MOUNT, tokenFile: OPENBAO_EXECUTOR_TOKEN_FILE }, undefined, env) });
}
