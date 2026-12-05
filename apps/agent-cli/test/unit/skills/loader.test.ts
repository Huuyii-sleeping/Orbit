import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  activateConditionalSkillsForPaths,
  expandSkillContent,
  getConfiguredSkills,
  getConfiguredSkillSummaries,
  getSkillCatalog,
  listSkillSummaries,
  listSkills,
  loadSkill,
  parseConfiguredSkillNames,
  resolveBoundSkills,
  resolveSkillHubRoots,
  selectSkillsForContext,
  skillMatchesPaths,
  toPromptSkillCatalogBlocks,
  toPromptSkillBlocks,
} from "../../../src/skills/loader.js";

describe("skills/loader", () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  function createSkillRoot(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-cli-skills-"));
    tempRoots.push(root);
    return root;
  }

  function writeSkill(root: string, name: string, body: string): void {
    const skillDir = path.join(root, name);
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), body);
  }

  function writeSkillHubPackage(root: string, sourceType: "remote" | "custom", id: string, version: string, body: string): void {
    const packageDir = path.join(root, sourceType, id, version);
    fs.mkdirSync(packageDir, { recursive: true });
    fs.writeFileSync(path.join(packageDir, "SKILL.md"), body);
    fs.writeFileSync(
      path.join(packageDir, "skill.json"),
      JSON.stringify({
        id,
        name: id,
        summary: "Test skill.",
        category: "test",
        provider: "test",
        version,
        runtime: "local",
        permissions: [],
        updatedAt: "2026-07-03",
        maturity: "stable",
        tags: [],
        entry: "SKILL.md",
      }),
    );
  }

  it("discovers skill files and parses frontmatter metadata", () => {
    const root = createSkillRoot();
    writeSkill(
      root,
      "apply-change",
      [
        "---",
        "name: workspace-review",
        "description: Review workspace changes.",
        "---",
        "",
        "# Apply Change",
        "",
        "Review the workspace changes.",
      ].join("\n"),
    );

    const skills = listSkills({ roots: [root] });

    expect(skills).toHaveLength(1);
    expect(skills[0]?.name).toBe("workspace-review");
    expect(skills[0]?.description).toBe("Review workspace changes.");
    expect(skills[0]?.content).toContain("Review the workspace changes.");
  });

  it("discovers skill summaries without exposing full skill body", () => {
    const root = createSkillRoot();
    writeSkill(
      root,
      "summary",
      [
        "---",
        "name: summary",
        "description: Summary only.",
        "---",
        "",
        "Private body detail that should only appear after load_skill.",
      ].join("\n"),
    );

    const summaries = listSkillSummaries({ roots: [root] });
    const loaded = loadSkill("summary", { roots: [root] });

    expect(summaries).toHaveLength(1);
    expect("content" in summaries[0]!).toBe(false);
    expect(summaries[0]?.description).toBe("Summary only.");
    expect(loaded?.content).toContain("Private body detail");
  });

  it("tracks configured skills and missing names deterministically", () => {
    const root = createSkillRoot();
    writeSkill(root, "apply-change", "Review the workspace changes.");
    writeSkill(root, "review", "Review the current code.");

    const catalog = getSkillCatalog({
      roots: [root],
      env: { ...process.env, AGENT_SKILLS: "apply-change,missing-skill" },
    });
    const configured = getConfiguredSkills({
      roots: [root],
      env: { ...process.env, AGENT_SKILLS: "apply-change,missing-skill" },
    });

    expect(parseConfiguredSkillNames({ AGENT_SKILLS: "all" })).toEqual({ includeAll: true, names: [] });
    expect(catalog.loadedNames).toEqual(["apply-change"]);
    expect(catalog.missingNames).toEqual(["missing-skill"]);
    expect(configured.selected).toHaveLength(1);
    expect(loadSkill("review", { roots: [root] })?.content).toContain("Review the current code.");
    expect(toPromptSkillBlocks(configured.selected)[0]).toContain("### apply-change");
  });

  it("resolves version-bound SkillHub packages from configured roots", () => {
    const root = createSkillRoot();
    writeSkillHubPackage(
      root,
      "remote",
      "remote-review",
      "1.2.0",
      ["---", "name: remote-review", "description: Review remotely.", "source: remote", "---", "Use exact remote version."].join("\n"),
    );

    const resolved = resolveBoundSkills(
      {
        id: "agent-1",
        name: "Agent",
        skills: [{ skillId: "remote-review", version: "1.2.0", sourceType: "remote", registrySource: "official" }],
      },
      { skillHubRoots: [root] },
    );

    expect(resolveSkillHubRoots({ env: { AGENT_SKILLHUB_ROOTS: root } })).toEqual([root]);
    expect(resolveSkillHubRoots({ env: { SKILLHUB_DATA_ROOT: root } })).toEqual([root]);
    expect(resolveSkillHubRoots({ env: { AGENT_SKILLHUB_ROOTS: root, SKILLHUB_DATA_ROOT: createSkillRoot() } })).toEqual([root]);
    expect(resolved).toMatchObject({
      ok: true,
      skills: [{ name: "remote-review", sourceType: "remote", content: "Use exact remote version." }],
    });
  });

  it("reports structured issues for missing bound SkillHub packages", () => {
    const root = createSkillRoot();

    const resolved = resolveBoundSkills(
      {
        id: "agent-1",
        name: "Agent",
        skills: [{ skillId: "missing-skill", version: "1.0.0", sourceType: "remote", registrySource: "official" }],
      },
      { skillHubRoots: [root] },
    );

    expect(resolved).toEqual({
      ok: false,
      issues: [
        {
          skillId: "missing-skill",
          version: "1.0.0",
          sourceType: "remote",
          code: "SKILL_PACKAGE_NOT_FOUND",
          message: "skill package not found: remote/missing-skill/1.0.0",
        },
      ],
    });
  });

  it("uses the builtin package manifest version and rejects a different binding", () => {
    const root = createSkillRoot();
    writeSkill(root, "memory-context", "---\nname: memory-context\n---\nUse stored context.");
    fs.writeFileSync(path.join(root, "memory-context", "skill.json"), JSON.stringify({ version: "0.8.0" }));
    const binding = { skillId: "memory-context", version: "0.8.0", sourceType: "builtin" as const, registrySource: "local" as const };
    const options = { roots: [root] };

    expect(resolveBoundSkills({ id: "test", name: "Test", skills: [binding] }, options)).toMatchObject({
      ok: true, skills: [{ name: "memory-context", content: "Use stored context." }],
    });
    expect(resolveBoundSkills({ id: "test", name: "Test", skills: [{ ...binding, version: "0.9.0" }] }, options)).toMatchObject({
      ok: false, issues: [{ code: "SKILL_VERSION_MISMATCH" }],
    });
  });

  it("tracks configured skill summaries without loading full content", () => {
    const root = createSkillRoot();
    writeSkill(root, "apply-change", "Review the workspace changes.");

    const configured = getConfiguredSkillSummaries({
      roots: [root],
      env: { ...process.env, AGENT_SKILLS: "apply-change" },
    });

    expect(configured.selected).toHaveLength(1);
    expect(configured.selected[0]?.name).toBe("apply-change");
    expect("content" in configured.selected[0]!).toBe(false);
  });

  it("normalizes rich skill metadata and blocks shell for untrusted sources", () => {
    const root = createSkillRoot();
    writeSkill(
      root,
      "review",
      [
        "---",
        "name: review-skill",
        "description: Review code safely.",
        "allowed-tools: read_file, bash",
        "model: coding",
        "paths: apps/**, src/*.ts",
        "source: mcp",
        "---",
        "",
        "# Review",
        "",
        "```bash",
        "echo blocked",
        "```",
      ].join("\n"),
    );

    const skill = listSkills({ roots: [root] })[0];

    expect(skill?.allowedTools).toEqual(["read_file", "bash"]);
    expect(skill?.model).toBe("coding");
    expect(skill?.pathPatterns).toEqual(["apps/**", "src/*.ts"]);
    expect(skill?.sourceType).toBe("mcp");
    expect(skill?.containsShellCommands).toBe(true);
    expect(skill?.canRunShell).toBe(false);
  });

  it("parses yaml-list frontmatter values and allows explicit local shell skills", () => {
    const root = createSkillRoot();
    writeSkill(
      root,
      "builder",
      [
        "---",
        "name: builder",
        "description: Build project.",
        "allowed-tools:",
        "  - bash",
        "  - read_file",
        "paths:",
        "  - packages/*",
        "  - apps/**",
        "source: local",
        "---",
        "",
        "```sh",
        "npm test",
        "```",
      ].join("\n"),
    );

    const skill = listSkills({ roots: [root] })[0];

    expect(skill?.allowedTools).toEqual(["bash", "read_file"]);
    expect(skill?.pathPatterns).toEqual(["packages/*", "apps/**"]);
    expect(skill?.sourceType).toBe("local");
    expect(skill?.containsShellCommands).toBe(true);
    expect(skill?.canRunShell).toBe(true);
  });

  it("expands safe skill variables without mutating loaded content", () => {
    const root = createSkillRoot();
    writeSkill(root, "vars", "Use ${SKILL_DIR} during ${SESSION_ID}.");
    const skill = loadSkill("vars", { roots: [root] });

    expect(skill).not.toBeNull();
    expect(expandSkillContent(skill!, { sessionId: "s1" })).toContain(path.join(root, "vars"));
    expect(expandSkillContent(skill!, { sessionId: "s1" })).toContain("s1");
    expect(skill?.content).toContain("${SKILL_DIR}");
  });

  it("adds base directory context only when loading full skill content", () => {
    const root = createSkillRoot();
    writeSkill(root, "vars", "Use ${SKILL_DIR} during ${SESSION_ID}.");
    const skill = loadSkill("vars", { roots: [root] });

    expect(skill).not.toBeNull();
    expect(skill?.baseDir).toBe(path.join(root, "vars"));
    expect(expandSkillContent(skill!, { sessionId: "s1" })).toContain(
      `Base directory for this skill: ${path.join(root, "vars")}`,
    );
    expect(expandSkillContent(skill!, { sessionId: "s1" })).toContain("Use ");
    expect(skill?.content).not.toContain("Base directory for this skill");
  });

  it("matches skills to path context with conservative glob support", () => {
    const root = createSkillRoot();
    writeSkill(root, "apps", ["---", "paths: apps/**, src/*.ts, README.md", "---", "Use me."].join("\n"));
    writeSkill(root, "global", "Always available.");

    const [appsSkill, globalSkill] = listSkills({ roots: [root] });

    expect(skillMatchesPaths(appsSkill!, ["apps/agent-cli/src/entrypoints/server.ts"])).toBe(true);
    expect(skillMatchesPaths(appsSkill!, ["src/index.ts"])).toBe(true);
    expect(skillMatchesPaths(appsSkill!, ["README.md"])).toBe(true);
    expect(skillMatchesPaths(appsSkill!, ["docs/index.md"])).toBe(false);
    expect(skillMatchesPaths(globalSkill!, ["docs/index.md"])).toBe(true);
    expect(selectSkillsForContext([appsSkill!, globalSkill!], ["docs/index.md"]).map((skill) => skill.name)).toEqual([
      "global",
    ]);
  });

  it("activates path-scoped skills only after matching context paths", () => {
    const root = createSkillRoot();
    writeSkill(root, "apps", ["---", "paths: apps/**", "---", "Use apps workflow."].join("\n"));
    writeSkill(root, "global", "Always available.");

    const summaries = listSkillSummaries({ roots: [root] });

    expect(toPromptSkillCatalogBlocks(summaries).join("\n")).toContain("global");
    expect(toPromptSkillCatalogBlocks(summaries).join("\n")).not.toContain("apps");
    expect(activateConditionalSkillsForPaths(summaries, ["docs/index.md"]).map((skill) => skill.name)).toEqual([]);
    expect(activateConditionalSkillsForPaths(summaries, ["apps/agent-cli/src/entrypoints/server.ts"]).map((skill) => skill.name)).toEqual([
      "apps",
    ]);
  });

  it("exports compact governance metadata in prompt skill blocks", () => {
    const root = createSkillRoot();
    writeSkill(
      root,
      "review",
      [
        "---",
        "allowed-tools: read_file",
        "model: coding",
        "paths: apps/**",
        "source: project",
        "---",
        "Review ${SESSION_ID}.",
      ].join("\n"),
    );

    const block = toPromptSkillBlocks(listSkills({ roots: [root] }), { sessionId: "session_1" })[0];

    expect(block).toContain("### review");
    expect(block).toContain("source=project");
    expect(block).toContain("allowed_tools=read_file");
    expect(block).toContain("paths=apps/**");
    expect(block).toContain("Review session_1.");
  });

  it("exports compact skill catalog prompt blocks without full content", () => {
    const root = createSkillRoot();
    writeSkill(
      root,
      "review",
      [
        "---",
        "description: Review code safely.",
        "allowed-tools: read_file",
        "paths: apps/**",
        "source: project",
        "---",
        "Full body should be hidden until load_skill.",
      ].join("\n"),
    );
    writeSkill(root, "global", ["---", "description: Always available.", "---", "Global hidden body."].join("\n"));

    const block = toPromptSkillCatalogBlocks(listSkillSummaries({ roots: [root] })).join("\n");

    expect(block).toContain("### global");
    expect(block).toContain("Always available.");
    expect(block).toContain("load_skill");
    expect(block).not.toContain("Global hidden body.");
    expect(block).not.toContain("Full body should be hidden");
    expect(block).not.toContain("### review");
  });
});
