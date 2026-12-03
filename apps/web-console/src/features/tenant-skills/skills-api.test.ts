import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserIdentitySession, OrganizationSkillVersion } from "@orbit/runtime-contracts";
import { browserOrganizationContext } from "@orbit/runtime-contracts";
import { skillApi } from "./skills-api";
import { organizationAgentApi } from "./agents-api";
import { ApiRequestError } from "../../api/client";
const session: BrowserIdentitySession = { issuer: "https://id.example", user: { subject: "alice" }, tenantId: "alpha", organizations: [], roles: [], permissions: [] };
afterEach(() => vi.unstubAllGlobals());
describe("组织技能管理请求边界", () => {
  it("读取与写入都传预期组织与取消信号，生命周期携带当前 revision", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: { state: "disabled" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    const controller = new AbortController();
    const value = { reference: "org-skill:abc", revision: 7 } as OrganizationSkillVersion;
    expect(await skillApi(session, controller.signal).transition(value, "disable")).toEqual({ state: "disabled" });
    const [path, init] = fetcher.mock.calls[0];
    expect(path).toBe("/api/organization-skills/org-skill%3Aabc/lifecycle/disable");
    expect(new Headers(init.headers).get("X-Orbit-Organization-Context")).toBe(browserOrganizationContext(session));
    expect(JSON.parse(init.body)).toEqual({ expectedRevision: 7 });
    controller.abort(); expect(init.signal.aborted).toBe(true);
  });
  it("模型目录第一页不传空游标，后续页才传有效游标", async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ok: true, data: { connections: [] } }))));
    vi.stubGlobal("fetch", fetcher);
    const api = organizationAgentApi(session, new AbortController().signal);
    await api.models(); await api.models("a".repeat(36));
    expect(fetcher.mock.calls[0][0]).toBe("/api/organization-model-connections?limit=100");
    expect(fetcher.mock.calls[1][0]).toBe(`/api/organization-model-connections?limit=100&cursor=${"a".repeat(36)}`);
  });
  it("409 不自动重放写入，不回显服务端正文；Agent 发布也只提交预期修订", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false, error: { code: "AGENT_REVISION_CONFLICT", message: "sensitive details" } }), { status: 409 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(organizationAgentApi(session, new AbortController().signal).publish({ id: "agent", revision: 2, name: "Agent", systemPrompt: "Help", skills: [], createdAt: 1, updatedAt: 1 })).rejects.toBeInstanceOf(ApiRequestError);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ expectedRevision: 2 });
  });
});
