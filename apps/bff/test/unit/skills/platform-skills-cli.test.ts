import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
const exec = promisify(execFile);
it("公共治理 CLI 在隔离真实库中导入、停用、冲突、恢复、撤回与回收，不能伪造 actor", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-platform-cli-"));
  try {
    const file = join(root, "package.json");
    await writeFile(file, JSON.stringify({ files: [
      { path: "SKILL.md", content: "---\nname: cli-guide\ndescription: Guide\n---\nCLI fixture" },
      { path: "skill.json", content: '{"id":"cli-guide","name":"CLI guide","version":"1.0.0"}' },
    ] }));
    const command = (...args: string[]) => exec(process.execPath, ["--import", createRequire(import.meta.url).resolve("tsx"), fileURLToPath(new URL("../../../src/entrypoints/public-skills-admin.ts", import.meta.url)), ...args], { env: { ...process.env, SOP_DATA_ROOT: join(root, "sops") }, timeout: 10_000 });
    const call = async (...args: string[]) => JSON.parse((await command(...args)).stdout);
    const one = await call("import", file); expect(one.scope).toBe("public");
    expect((await call("list")).items).toContainEqual(one);
    expect((await call("references", one.reference)).totalVersions).toBe(0);
    const disabled = await call("disable", one.reference, String(one.revision)); expect(disabled.state).toBe("disabled");
    await expect(command("restore", one.reference, String(one.revision))).rejects.toThrow();
    const restored = await call("restore", one.reference, String(disabled.revision));
    const withdrawn = await call("withdraw", one.reference, String(restored.revision));
    const reclaimed = await call("reclaim", one.reference, String(withdrawn.revision)); expect(reclaimed.state).toBe("reclaimed");
    expect(await call("get", one.reference)).toEqual(reclaimed);
    const audit = await call("audit"); expect(audit).toHaveLength(5);
    expect(audit.every((event: { actor: string }) => /.+:.+:-?\d+$/.test(event.actor))).toBe(true);
    await expect(command("import", file, "spoofed-actor")).rejects.toThrow();
    expect(await call("audit")).toEqual(audit);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 25_000);
