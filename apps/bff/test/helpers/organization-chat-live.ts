import { expect } from "vitest";
import type { cookieJar } from "./workflow-http-fixture.js";
import { setTimeout as delay } from "node:timers/promises";

/** 由隔离 Keycloak/OpenBao 主 fixture 提供真实服务，用来验收 M3 新入口。 */
export async function verifyOrganizationChat(input: {
  baseURL: string; alice: ReturnType<typeof cookieJar>; bob: ReturnType<typeof cookieJar>; mallory: ReturnType<typeof cookieJar>;
  api: (jar: ReturnType<typeof cookieJar>, path: string, body?: unknown, method?: string) => Promise<any>;
  modelReference: string; state: { hold: boolean }; requests: Array<{ body: Record<string, any> }>;
  restart(): Promise<void>; loginEditor(): Promise<ReturnType<typeof cookieJar>>;
  logoutEditor(): Promise<void>;
  skillReferences?: string[]; expectedSkillText?: string; expectedPublicSkillText?: string; forbiddenSkillText?: string;
}) {
  const { api, alice, bob, mallory } = input;
  const agents = "/api/organization-agents"; const sessions = "/api/organization-sessions";
  const createdAgent = await api(alice, agents, { name: "组织聊天助手", instructions: "Answer as a helpful assistant.", modelReference: input.modelReference, ...(input.skillReferences ? { skillReferences: input.skillReferences } : {}) });
  expect(createdAgent.status, JSON.stringify(createdAgent)).toBe(201);
  expect((await api(bob, agents, { name: "unauthorized", instructions: "x", modelReference: input.modelReference })).status).toBe(403);
  expect((await api(alice, `${agents}/${createdAgent.data.id}`, { name: "x", instructions: "x", modelReference: input.modelReference, expectedRevision: 99 }, "PUT")).status).toBe(409);
  const published = await api(bob, `${agents}/${createdAgent.data.id}/versions`, { expectedRevision: 0 }); expect(published.status, JSON.stringify(published)).toBe(201);
  const created = await api(alice, sessions, { title: "private-chat", agentProfileId: createdAgent.data.id, agentVersionId: published.data.id });
  expect(created.status, JSON.stringify(created)).toBe(201); const id = created.data.id; const path = `${sessions}/${id}`;
  expect(created.data.visibility).toBe("private");
  expect((await api(bob, path)).status).toBe(404); expect((await api(mallory, path)).status).toBe(404);
  expect((await api(mallory, `${path}/history`)).status).toBe(404);
  expect((await api(mallory, sessions, { title: "foreign", agentProfileId: createdAgent.data.id, agentVersionId: published.data.id })).status).toBe(404);
  const awaitRun = async (runId: string, jar = alice) => {
    let result: any;
    await expect.poll(async () => { result = await api(jar, `${path}/runs/${runId}`); return ["succeeded", "failed", "cancelled"].includes(result.data?.status); }, { timeout: 12_000 }).toBe(true);
    return result.data;
  };
  const command = { idempotencyKey: "one", message: "First private message" };
  const before = input.requests.length;
  const [first, retry] = await Promise.all([api(alice, `${path}/messages`, command), api(alice, `${path}/messages`, command)]);
  expect(first.status, JSON.stringify(first)).toBe(202); expect(retry.status).toBe(202); expect(first.data.id).toBe(retry.data.id);
  expect((await awaitRun(first.data.id)).status).toBe("succeeded"); expect(input.requests).toHaveLength(before + 1);
  if (input.expectedSkillText) {
    expect(JSON.stringify(input.requests.at(-1)?.body)).toContain(input.expectedSkillText);
    if (input.expectedPublicSkillText) expect(JSON.stringify(input.requests.at(-1)?.body)).toContain(input.expectedPublicSkillText);
    if (input.forbiddenSkillText) expect(JSON.stringify(input.requests.at(-1)?.body)).not.toContain(input.forbiddenSkillText);
    expect(input.requests.at(-1)?.body.tools ?? []).toHaveLength(0);
    expect(published.data.skillPolicy.bindings).toHaveLength(input.skillReferences!.length);
    expect(published.data.skillPolicy.bindings[0].packageSha256).toMatch(/^[a-f0-9]{64}$/);
  }
  expect((await api(alice, `${path}/messages`, { ...command, message: "changed" })).status).toBe(409);
  expect((await api(alice, `${path}/history`)).data.messages.map((message: { content: string }) => message.content)).toEqual([command.message, '{"text":"adapter-ok"}']);
  if (input.skillReferences?.length) {
    const skillPath = `/api/organization-skills/${encodeURIComponent(input.skillReferences[0]!)}`;
    const refs = await api(alice, `${skillPath}/references`);
    expect(refs.data).toMatchObject({ totalProfiles: 1, totalVersions: 1 });
    const state = (await api(alice, skillPath)).data;
    expect((await api(bob, `${skillPath}/lifecycle/disable`, { expectedRevision: state.revision })).data.state).toBe("disabled");
    const requestsBeforeDisabled = input.requests.length;
    expect((await api(alice, `${path}/messages`, { idempotencyKey: "disabled-skill", message: "must not execute" })).error.code).toBe("SKILL_UNAVAILABLE_FOR_USE");
    expect((await api(alice, `${path}/history`)).status).toBe(200);
    expect((await api(alice, `${path}/runs/${first.data.id}`)).status).toBe(200);
    expect(input.requests).toHaveLength(requestsBeforeDisabled);
    const disabled = (await api(alice, skillPath)).data;
    expect((await api(bob, `${skillPath}/lifecycle/reclaim`, { expectedRevision: disabled.revision })).error.code).toBe("SKILL_REFERENCED");
    expect((await api(bob, `${skillPath}/lifecycle/restore`, { expectedRevision: state.revision })).error.code).toBe("SKILL_REVISION_CONFLICT");
    expect((await api(bob, `${skillPath}/lifecycle/restore`, { expectedRevision: disabled.revision })).data.state).toBe("active");
  }
  await input.restart();
  const replayed = await api(alice, `${path}/messages`, command); expect(replayed.data.id).toBe(first.data.id); expect(input.requests).toHaveLength(before + 1);
  const stream = await fetch(`${input.baseURL}${path}/runs/${first.data.id}/events`, { headers: { Cookie: alice.header() }, signal: AbortSignal.timeout(5_000) });
  expect(stream.status).toBe(200); const events = await stream.text(); expect(events).toContain("run.final"); expect(events).toContain("adapter-ok");
  const repeated = await fetch(`${input.baseURL}${path}/runs/${first.data.id}/events`, { headers: { Cookie: alice.header(), "Last-Event-ID": "1" }, signal: AbortSignal.timeout(5_000) });
  expect((await repeated.text()).includes("id: 1\n")).toBe(false);
  expect((await api(alice, `${path}/visibility`, { expectedRevision: 0, visibility: "organization" }, "PATCH")).status).toBe(200);
  expect((await api(bob, `${path}/history`)).status).toBe(200);
  expect((await api(bob, `${path}/visibility`, { expectedRevision: 1, visibility: "private" }, "PATCH")).status).toBe(403);
  expect((await api(bob, `${path}/messages`, { idempotencyKey: "not-a-sender", message: "x" })).status).toBe(403);
  let editor = await input.loginEditor();
  const editorMessage = await api(editor, `${path}/messages`, { idempotencyKey: "shared-message", message: "Shared participant message" });
  expect(editorMessage.status, JSON.stringify(editorMessage)).toBe(202); expect((await awaitRun(editorMessage.data.id, editor)).status).toBe("succeeded");
  expect(JSON.stringify(input.requests.at(-1)?.body)).toContain(command.message);
  // 先断开订阅，执行仍继续；共享收回会主动关闭其他成员的活动流，显式取消才终止执行。
  input.state.hold = true;
  const hanging = await api(alice, `${path}/messages`, { idempotencyKey: "hold", message: "Hold request" }); expect(hanging.status).toBe(202);
  const activeURL = `${input.baseURL}${path}/runs/${hanging.data.id}/events`;
  const detached = await fetch(activeURL, { headers: { Cookie: alice.header() }, signal: AbortSignal.timeout(5_000) }); expect(detached.status).toBe(200); await detached.body!.cancel();
  expect((await api(alice, `${path}/runs/${hanging.data.id}`)).data.status).toBe("running");
  expect((await api(alice, `${path}/messages`, { idempotencyKey: "busy", message: "race" })).status).toBe(409);
  const logoutDeadline = AbortSignal.timeout(15_000);
  const logoutStream = await fetch(activeURL, { headers: { Cookie: editor.header() }, signal: logoutDeadline }); expect(logoutStream.status).toBe(200);
  const logoutReader = logoutStream.body!.getReader(); await logoutReader.read();
  const logoutClosed = (async () => {
    try { while (!(await logoutReader.read()).done) { /* drain until the server closes this stream */ } }
    catch { /* expected server-side close; a client timeout is rejected below */ }
    finally { logoutReader.releaseLock(); }
  })();
  await input.logoutEditor();
  // Keycloak 按 sid 异步投递注销；先确认 BFF 已撤销该登录，再独立验证活动流及时关闭。
  await expect.poll(async () => (await api(editor, "/api/auth/session")).status, { timeout: 10_000 }).toBe(401);
  expect(await Promise.race([logoutClosed.then(() => true), delay(2_000).then(() => false)]), "BFF session revocation must close SSE within two seconds").toBe(true);
  expect(logoutDeadline.aborted, "Client timeout must never count as server-side revocation").toBe(false);
  expect((await api(editor, `${path}/history`)).status).toBe(401); editor = await input.loginEditor();
  const sharedDeadline = AbortSignal.timeout(5_000);
  const sharedStream = await fetch(activeURL, { headers: { Cookie: editor.header() }, signal: sharedDeadline }); expect(sharedStream.status).toBe(200);
  const reader = sharedStream.body!.getReader(); await reader.read();
  expect((await api(alice, `${path}/visibility`, { expectedRevision: 1, visibility: "private" }, "PATCH")).status).toBe(200);
  try { while (!(await reader.read()).done) { /* drain frames already sent before revocation */ } } catch { /* expected server-side close */ } finally { reader.releaseLock(); }
  expect(sharedDeadline.aborted, "Visibility revocation must close SSE before the client timeout").toBe(false);
  expect((await api(editor, `${path}/history`)).status).toBe(404);
  expect((await api(alice, `${path}/runs/${hanging.data.id}/cancel`, {})).data.status).toBe("cancelled"); input.state.hold = false;
  for (let i = 0; i < 2; i++) {
    const command = { idempotencyKey: `long-${i}`, message: `${"History context ".repeat(35)} ${i}` };
    let sent = await api(alice, `${path}/messages`, command);
    if (sent.status === 429) {
      expect(sent.error.code).toBe("TENANT_REQUEST_RATE_LIMIT");
      await delay(61_000); sent = await api(alice, `${path}/messages`, command);
    }
    expect(sent.status).toBe(202); expect((await awaitRun(sent.data.id)).status).toBe("succeeded");
  }
  const compactCommand = { idempotencyKey: "compact", keepRecent: 2 };
  let compact = await api(alice, `${path}/compact`, compactCommand);
  if (compact.status === 429) {
    expect(compact.error.code).toBe("TENANT_REQUEST_RATE_LIMIT");
    await delay(61_000); compact = await api(alice, `${path}/compact`, compactCommand);
  }
  expect(compact.status).toBe(202);
  expect((await awaitRun(compact.data.id)).status).toBe("succeeded");
  const compacted = await api(alice, `${path}/history`); expect(compacted.data.messages).toHaveLength(2); expect(compacted.data.summary).toContain("adapter-ok");
  await input.restart(); expect((await api(alice, `${path}/history`)).data.summary).toContain("adapter-ok");
  let final = await api(alice, `${path}/messages`, { idempotencyKey: "after-summary", message: "Continue" });
  if (final.status === 429) {
    expect(final.error.code).toBe("TENANT_REQUEST_RATE_LIMIT");
    console.info("M3 combined acceptance reached the production execution rate limit; checking recovery after the window.");
    await delay(61_000);
    final = await api(alice, `${path}/messages`, { idempotencyKey: "after-summary", message: "Continue" });
  }
  expect(final.status, JSON.stringify(final)).toBe(202); expect((await awaitRun(final.data.id)).status).toBe("succeeded");
  expect(JSON.stringify(input.requests.at(-1)?.body)).toContain("Historical conversation summary");
  if (input.expectedSkillText) expect(JSON.stringify(input.requests.at(-1)?.body)).toContain(input.expectedSkillText);
  expect((await api(alice, path, { expectedRevision: 2 }, "DELETE")).status).toBe(200);
  expect((await api(alice, `${path}/history`)).status).toBe(404);
  return id;
}
