import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runWithServiceTenant } from "@orbit/service-auth";
import { OrganizationModelKeyReader } from "../../../src/services/organization-model-key-reader.js";

const roots: string[] = [];
const tenant = { issuer: "https://id.example", tenantId: "alpha", subject: "alice" };
const credential = { name: "primary", version: 2 };
const response = (key = "organization-secret", version = 2) => Response.json({ data: {
  data: { apiKey: key }, metadata: { version, destroyed: false, deletion_time: "" },
} });
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "orbit-model-reader-")); roots.push(root);
  const tokenFile = join(root, "token"); await writeFile(tokenFile, "executor-only-token", { mode: 0o600 });
  const fetchImpl = vi.fn<typeof fetch>(async () => response());
  return { reader: new OrganizationModelKeyReader({ baseURL: "https://bao.example", mount: "models", tokenFile }, fetchImpl), fetchImpl, tokenFile };
}

describe("执行端组织模型密钥读取", () => {
  it("只按可信组织读取固定版本，每次重读并验证版本，不回退本机/环境凭据", async () => {
    const { reader, fetchImpl, tokenFile } = await fixture();
    await expect(runWithServiceTenant(tenant, () => reader.read(credential))).resolves.toBe("organization-secret");
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toMatch(/^https:\/\/bao.example\/v1\/models\/data\/organizations\/[a-f0-9]{64}\/models\/primary\?version=2$/);
    expect(init).toMatchObject({ redirect: "error", headers: { "X-Vault-Token": "executor-only-token" } });
    await writeFile(tokenFile, "rotated-executor-token"); fetchImpl.mockResolvedValueOnce(response("rotated-secret"));
    await expect(runWithServiceTenant(tenant, () => reader.read(credential))).resolves.toBe("rotated-secret");
    expect(fetchImpl.mock.calls[1]?.[1]?.headers).toMatchObject({ "X-Vault-Token": "rotated-executor-token" });
    await runWithServiceTenant({ ...tenant, tenantId: "beta" }, () => reader.read(credential));
    expect(fetchImpl.mock.calls[2]?.[0]).not.toBe(url);
  });

  it("缺失身份、非法路径和取消都在发送请求前拒绝", async () => {
    const { reader, fetchImpl } = await fixture();
    await expect(reader.read(credential)).rejects.toMatchObject({ code: "MODEL_CREDENTIAL_UNAVAILABLE" });
    await runWithServiceTenant(tenant, async () => {
      await expect(reader.read({ name: "../beta", version: 2 })).rejects.toMatchObject({ code: "MODEL_CREDENTIAL_UNAVAILABLE" });
      await expect(reader.read({ name: "primary", version: 0 })).rejects.toMatchObject({ code: "MODEL_CREDENTIAL_UNAVAILABLE" });
      await expect(reader.read(credential, AbortSignal.abort())).rejects.toMatchObject({ code: "MODEL_CREDENTIAL_CANCELLED" });
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("元数据版本不符、空/畸形密钥、删除销毁和服务错误均拒绝且不泄漏响应", async () => {
    const { reader, fetchImpl } = await fixture();
    const unavailable = { code: "MODEL_CREDENTIAL_UNAVAILABLE", message: "组织模型凭据不可用。" };
    for (const reply of [response("wrong-version-secret", 3), response(""), response("x".repeat(8193)), response("with\nnewline"),
      Response.json({ data: { data: { apiKey: "private" }, metadata: { version: 2, destroyed: true, deletion_time: "" } } }),
      Response.json({ data: { data: { apiKey: "private" }, metadata: { version: 2, destroyed: false, deletion_time: "deleted" } } }),
      Response.json({ errors: ["executor-only-token"] }, { status: 403 }), new Response("invalid-private-json"),
      new Response("x".repeat(65537))]) {
      fetchImpl.mockResolvedValueOnce(reply);
      await expect(runWithServiceTenant(tenant, () => reader.read(credential))).rejects.toMatchObject(unavailable);
    }
    fetchImpl.mockRejectedValueOnce(new Error("executor-only-token"));
    await expect(runWithServiceTenant(tenant, () => reader.read(credential))).rejects.toMatchObject(unavailable);
  });

  it("取消等待中的网络请求，释放响应并返回可识别的取消错误", async () => {
    const { reader, fetchImpl } = await fixture();
    let started!: () => void;
    const began = new Promise<void>((resolve) => { started = resolve; });
    fetchImpl.mockImplementationOnce(async (_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true }); started();
    }));
    const controller = new AbortController();
    const pending = runWithServiceTenant(tenant, () => reader.read(credential, controller.signal));
    const failure = expect(pending).rejects.toMatchObject({ code: "MODEL_CREDENTIAL_CANCELLED" });
    await began; controller.abort(); await failure;
  });
});
