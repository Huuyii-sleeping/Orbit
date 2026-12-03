import { describe, it, expect } from "vitest";
import { createOrganizationModelResolver } from "../../../src/bootstrap/organization-models.js";

describe("组织模型生产装配", () => {
  it("缺省关闭，显式开启时完整配置必需；生产不能使用明文控制面或凭据地址", () => {
    expect(createOrganizationModelResolver({})).toBeUndefined();
    expect(() => createOrganizationModelResolver({ AGENT_SAAS_MODEL_ACCESS: "all" })).toThrow();
    expect(() => createOrganizationModelResolver({ AGENT_SAAS_MODEL_ACCESS: "restricted" })).toThrow("incomplete");
    const env = { NODE_ENV: "production", AGENT_SAAS_MODEL_ACCESS: "restricted", AGENT_SERVICE_TOKEN: "a".repeat(64), MODEL_CONTROL_BASE_URL: "https://bff.internal",
      OPENBAO_ADDR: "https://bao.internal", OPENBAO_MODEL_MOUNT: "models", OPENBAO_EXECUTOR_TOKEN_FILE: "/run/private-token" };
    expect(() => createOrganizationModelResolver(env)).not.toThrow();
    expect(() => createOrganizationModelResolver({ ...env, MODEL_CONTROL_BASE_URL: "http://127.0.0.1:3182" })).toThrow();
    expect(() => createOrganizationModelResolver({ ...env, OPENBAO_ADDR: "http://127.0.0.1:8200" })).toThrow();
  });
});
