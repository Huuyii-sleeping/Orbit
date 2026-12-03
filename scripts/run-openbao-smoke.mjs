import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const exec = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), "orbit-openbao-smoke-"));
const name = `orbit-openbao-${randomBytes(6).toString("hex")}`;
const token = randomBytes(32).toString("hex");
let started = false;
try {
  const envFile = join(root, "container.env");
  await writeFile(envFile, `BAO_DEV_ROOT_TOKEN_ID=${token}\nBAO_DEV_LISTEN_ADDRESS=0.0.0.0:8200\n`, { mode: 0o600 });
  console.info("Starting isolated OpenBao 2.4.0 KV v2...");
  await exec("docker", ["run", "--detach", "--rm", "--name", name, "--label", "com.orbit.test=m2-credentials",
    "--publish", "127.0.0.1::8200", "--env-file", envFile,
    "openbao/openbao@sha256:e32efa32d85567a7ff02ff91cd6e10da1bff809287db5cedfd9373c83437a80c", "server", "-dev"], { timeout: 180_000 });
  started = true;
  const { stdout } = await exec("docker", ["port", name, "8200/tcp"]);
  const baseURL = `http://127.0.0.1:${stdout.trim().split(":").at(-1)}`;
  const deadline = Date.now() + 45_000;
  while (true) {
    try { if ((await fetch(`${baseURL}/v1/sys/health`, { signal: AbortSignal.timeout(1_000) })).ok) break; } catch { /* readiness only */ }
    if (Date.now() > deadline) throw new Error("OpenBao readiness timeout");
    await delay(500);
  }
  const configPath = join(root, "fixture.json");
  await writeFile(configPath, JSON.stringify({ baseURL, token }), { mode: 0o600 });
  const result = await exec("pnpm", ["--filter", "agent-bff", "test", "test/live/openbao-model-connections.test.ts", "--maxWorkers=1", "--minWorkers=1"], {
    env: { ...process.env, NODE_ENV: "test", ORBIT_OPENBAO_FIXTURE_PATH: configPath }, timeout: 120_000, maxBuffer: 2_097_152,
  });
  process.stdout.write(result.stdout); process.stderr.write(result.stderr);
  if (process.argv.includes("--identity") || process.argv.includes("--chat") || process.argv.includes("--skills")) {
    console.info("Verifying complete M2 identity and model execution path...");
    const identity = await exec("pnpm", ["exec", "node", "scripts/run-keycloak-smoke.mjs", "--models", ...((process.argv.includes("--chat") || process.argv.includes("--skills")) ? ["--chat"] : []), ...(process.argv.includes("--skills") ? ["--skills"] : []), ...(process.argv.includes("--skills-browser") ? ["--skills-browser"] : [])], {
      env: { ...process.env, ORBIT_OPENBAO_FIXTURE_PATH: configPath }, timeout: 600_000, maxBuffer: 4_194_304,
    });
    process.stdout.write(identity.stdout); process.stderr.write(identity.stderr);
  }
} catch (error) {
  if (error.stdout) process.stdout.write(error.stdout);
  if (error.stderr) process.stderr.write(error.stderr);
  console.error("OpenBao smoke failed:", error.message, { code: error.code, signal: error.signal, killed: error.killed }); process.exitCode = 1;
} finally {
  if (started) {
    try { await exec("docker", ["rm", "--force", name]); }
    catch { console.error("Could not remove test container:", name); process.exitCode = 1; }
  }
  await rm(root, { recursive: true, force: true });
}
