import { expect } from "vitest";
import type { cookieJar } from "./workflow-http-fixture.js";

/** 只包含说明文本，不声明工具或脚本；通过真实供应商请求检查具体版本是否进入上下文。 */
export function organizationSkillFixture(version = "1.0.0", marker = "M4_PINNED_ORGANIZATION_GUIDE_V1") {
  return { files: [
    { path: "SKILL.md", content: `---\nname: writing-guide\ndescription: Organization writing guide\n---\n${marker}` },
    { path: "skill.json", content: JSON.stringify({ id: "writing-guide", name: "Writing guide", version, permissions: [] }) },
    { path: "references/notes.txt", content: "Use concise explanations." },
  ] };
}

/** Keycloak 真实角色验证编辑/发布分离、公共只读、私有隔离与固定版本。 */
export async function verifyOrganizationSkills(input: {
  alice: ReturnType<typeof cookieJar>; bob: ReturnType<typeof cookieJar>; mallory: ReturnType<typeof cookieJar>;
  api: (jar: ReturnType<typeof cookieJar>, path: string, body?: unknown, method?: string) => Promise<any>;
  publicReference: string; modelReference: string; betaModelReference: string;
}) {
  const { api, alice, bob, mallory } = input; const path = "/api/organization-skills";
  const one = await api(alice, path, organizationSkillFixture()); expect(one.status, JSON.stringify(one)).toBe(201);
  const reference = one.data.reference;
  for (const query of ["scope=public&scope=organization", "limit=1&limit=2", "scope%5Bname%5D=public", "unknown=value"]) {
    const malformed = await api(alice, `${path}?${query}`);
    expect(malformed.status, query).toBe(400); expect(malformed.error.code).toBe("SKILL_PAGE_INVALID");
  }
  const malformedPublish = await api(alice, `${path}/${encodeURIComponent(reference)}/publish`, { packageSha256: [one.data.packageSha256] });
  expect(malformedPublish.status).toBe(400); expect(malformedPublish.error.code).toBe("SKILL_INPUT_INVALID");
  expect((await api(bob, path, organizationSkillFixture())).status).toBe(403);
  expect((await api(alice, path, { ...organizationSkillFixture(), scope: "public" })).status).toBe(400);
  const malicious = organizationSkillFixture(); malicious.files.push({ path: "../escape.md", content: "escape" });
  expect((await api(alice, path, malicious)).status).toBe(400);
  expect((await api(alice, `/api/organization-agents`, { name: "unpublished", instructions: "x", modelReference: input.modelReference, skillReferences: [reference] })).status).toBe(409);
  expect((await api(mallory, `${path}/${encodeURIComponent(reference)}/package`)).status).toBe(404);
  const foreignBinding = await api(mallory, `/api/organization-agents`, { name: "foreign", instructions: "x", modelReference: input.betaModelReference, skillReferences: [reference] });
  expect(foreignBinding.status).toBe(404); expect(foreignBinding.error.code).toBe("SKILL_NOT_FOUND");
  const sameName = await api(mallory, path, organizationSkillFixture()); expect(sameName.status).toBe(201);
  expect(sameName.data.reference).not.toBe(reference);
  expect((await api(mallory, `${path}/${encodeURIComponent(sameName.data.reference)}/publish`, { packageSha256: sameName.data.packageSha256 })).status).toBe(200);
  expect((await api(mallory, `/api/organization-agents`, { name: "public-guide", instructions: "x", modelReference: input.betaModelReference, skillReferences: [input.publicReference] })).status).toBe(201);
  expect((await api(bob, `${path}/${encodeURIComponent(reference)}/publish`, { packageSha256: one.data.packageSha256 })).status).toBe(200);
  expect((await api(alice, path, organizationSkillFixture())).data.reference).toBe(reference);
  expect((await api(alice, path, organizationSkillFixture("1.0.0", "M4_OVERWRITE_MUST_FAIL"))).status).toBe(409);
  const two = await api(alice, path, organizationSkillFixture("2.0.0", "M4_NEW_VERSION_MUST_NOT_REPLACE_V1")); expect(two.status).toBe(201);
  expect((await api(bob, `${path}/${encodeURIComponent(two.data.reference)}/publish`, { packageSha256: two.data.packageSha256 })).status).toBe(200);
  const secondPath = `${path}/${encodeURIComponent(two.data.reference)}`;
  const secondState = (await api(alice, secondPath)).data;
  expect((await api(bob, `${secondPath}/lifecycle/withdraw`, { expectedRevision: secondState.revision })).data.state).toBe("withdrawn");
  const withdrawn = (await api(alice, secondPath)).data;
  expect((await api(bob, `${secondPath}/lifecycle/restore`, { expectedRevision: withdrawn.revision })).status).toBe(409);
  expect((await api(bob, `${secondPath}/lifecycle/reclaim`, { expectedRevision: withdrawn.revision })).data).toMatchObject({ state: "reclaimed", bytes: 0 });
  expect((await api(alice, `${secondPath}/package`)).status).toBe(410);
  expect((await api(alice, path, organizationSkillFixture("2.0.0", "M4_NEW_VERSION_MUST_NOT_REPLACE_V1"))).error.code).toBe("SKILL_VERSION_RECLAIMED");
  const downloaded = await api(alice, `${path}/${encodeURIComponent(reference)}/package`); expect(downloaded.status).toBe(200);
  expect(JSON.stringify(downloaded.data)).toContain("M4_PINNED_ORGANIZATION_GUIDE_V1");
  for (const jar of [alice, mallory]) {
    expect((await api(jar, `${path}?scope=public`)).data.items).toContainEqual(expect.objectContaining({ reference: input.publicReference, published: true }));
    expect((await api(jar, `${path}/${encodeURIComponent(input.publicReference)}/package`)).status).toBe(200);
  }
  const publicMeta = (await api(alice, `${path}/${encodeURIComponent(input.publicReference)}`)).data;
  expect((await api(alice, `${path}/${encodeURIComponent(input.publicReference)}/publish`, { packageSha256: publicMeta.packageSha256 })).status).toBe(403);
  for (const denied of ["/api/skills", "/api/skills/upload", "/api/tools"]) {
    expect((await api(alice, denied)).status).toBe(403);
  }
  const oversized = await api(alice, "/api/organization-agents", {
    name: "oversized-combined-context", instructions: "中".repeat(1900), modelReference: input.modelReference,
    skillReferences: [reference, input.publicReference],
  });
  expect(oversized.status).toBe(413); expect(oversized.error.code).toBe("AGENT_CONTEXT_LIMIT");
  return [reference, input.publicReference];
}
