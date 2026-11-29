import { mkdtemp, rm, writeFile, symlink, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runWithTenant } from "../../../src/identity/tenant-context.js";
import { OpenBaoModelCredentials, organizationModelSecretPrefix } from "../../../src/models/openbao-model-credentials.js";
import { configuredModelCredentials } from "../../../src/models/organization-model-connections.module.js";

const roots: string[] = [];
const tenant = { issuer: "https://id.example", tenantId: "alpha", subject: "alice" };
const reference = { name: "primary", version: 2 };
const available = () => Response.json({ data: { versions: { "2": { destroyed: false, deletion_time: "" } } } });
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "orbit-openbao-unit-")); roots.push(root);
  const tokenFile = join(root, "token"); await writeFile(tokenFile, "test-private-token", { mode: 0o600 });
  const fetchImpl = vi.fn<typeof fetch>(async () => available());
  const client = new OpenBaoModelCredentials({ baseURL: "https://bao.example", mount: "orbit", tokenFile }, fetchImpl);
  return { tokenFile, fetchImpl, client, root };
}

describe("OpenBao 固定凭据版本验证", () => {
  it("路径完全来自可信组织，按固定版本验证元数据，不请求密钥正文；Token 每次重读", async () => {
    const { client, fetchImpl, tokenFile } = await fixture();
    await runWithTenant(tenant, () => client.verify(reference));
    expect(fetchImpl).toHaveBeenLastCalledWith(`https://bao.example/v1/orbit/metadata/${organizationModelSecretPrefix(tenant)}/primary`, expect.objectContaining({
      redirect: "error", headers: { "X-Vault-Token": "test-private-token", Accept: "application/json" }, signal: expect.any(AbortSignal),
    }));
    await writeFile(tokenFile, "rotated-token");
    await runWithTenant(tenant, () => client.verify(reference));
    expect(fetchImpl.mock.calls.at(-1)?.[1]?.headers).toMatchObject({ "X-Vault-Token": "rotated-token" });
    expect(organizationModelSecretPrefix({ ...tenant, tenantId: "beta" })).not.toBe(organizationModelSecretPrefix(tenant));
    expect(organizationModelSecretPrefix({ ...tenant, issuer: "https://other.example" })).not.toBe(organizationModelSecretPrefix(tenant));
  });

  it("缺失身份、路径穿越和无效版本在远端请求前拒绝", async () => {
    const { client, fetchImpl } = await fixture();
    await expect(client.verify(reference)).rejects.toThrow("Trusted tenant context");
    await runWithTenant(tenant, async () => {
      for (const invalid of [{ ...reference, name: "../beta" }, { ...reference, version: 0 }, { ...reference, version: 1.5 }])
        await expect(client.verify(invalid)).rejects.toMatchObject({ code: "MODEL_CREDENTIAL_UNAVAILABLE" });
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("权限不足、网络失败、畸形与超大正文、已销毁/删除版本全部默认拒绝且错误脱敏", async () => {
    const { client, fetchImpl } = await fixture();
    for (const response of [Response.json({ error: "secret-provider-body" }, { status: 403 }), Response.json({ data: {} }),
      Response.json({ data: { versions: { "2": { destroyed: true, deletion_time: "" } } } }),
      Response.json({ data: { versions: { "2": { destroyed: false, deletion_time: "yesterday" } } } }),
      new Response("secret-provider-body"), new Response("x".repeat(65_537))]) {
      fetchImpl.mockResolvedValueOnce(response);
      await expect(runWithTenant(tenant, () => client.verify(reference))).rejects.toMatchObject({ statusCode: 503, message: "模型凭据服务不可用或固定版本已失效。" });
    }
    fetchImpl.mockRejectedValueOnce(new Error("test-private-token"));
    await expect(runWithTenant(tenant, () => client.verify(reference))).rejects.not.toThrow("test-private-token");
  });

  it("权限宽松、符号链接和超大 Token 文件不得用于认证；请求前失败", async () => {
    const { client, fetchImpl, tokenFile, root } = await fixture();
    await chmod(tokenFile, 0o644);
    await expect(runWithTenant(tenant, () => client.verify(reference))).rejects.toMatchObject({ statusCode: 503 });
    await chmod(tokenFile, 0o600); await writeFile(tokenFile, "x".repeat(8193));
    await expect(runWithTenant(tenant, () => client.verify(reference))).rejects.toMatchObject({ statusCode: 503 });
    const link = join(root, "link"); await symlink(tokenFile, link);
    const linked = new OpenBaoModelCredentials({ baseURL: "https://bao.example", mount: "orbit", tokenFile: link }, fetchImpl);
    await expect(runWithTenant(tenant, () => linked.verify(reference))).rejects.toMatchObject({ statusCode: 503 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("非测试回环要求 HTTPS，拒绝重定向基础地址、路径 mount 和不完整部署配置", () => {
    for (const baseURL of ["http://public.example", "https://bao.example/path", "https://user:password@bao.example", "https://bao.example?secret=value"]) {
      expect(() => new OpenBaoModelCredentials({ baseURL, mount: "orbit", tokenFile: "token" })).toThrow("configuration is invalid");
    }
    expect(() => new OpenBaoModelCredentials({ baseURL: "http://127.0.0.1:8200", mount: "orbit", tokenFile: "token" }, fetch, { NODE_ENV: "production" })).toThrow();
    expect(() => configuredModelCredentials({ OPENBAO_ADDR: "https://bao.example" })).toThrow("incomplete");
    expect(() => new OpenBaoModelCredentials({ baseURL: "https://bao.example", mount: "../other", tokenFile: "token" })).toThrow();
  });
});
