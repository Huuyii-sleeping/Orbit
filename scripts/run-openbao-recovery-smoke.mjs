import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { OpenBaoModelClient, organizationModelSecretPrefix } from "../packages/service-auth/dist/openbao-model-client.js";
import { runWithServiceTenant } from "../packages/service-auth/dist/index.js";

const exec = promisify(execFile);
const image = "openbao/openbao@sha256:e32efa32d85567a7ff02ff91cd6e10da1bff809287db5cedfd9373c83437a80c";
const root = await mkdtemp(join(tmpdir(), "orbit-openbao-recovery-"));
const prefix = `orbit-bao-recovery-${randomUUID().slice(0, 8)}`;
const running = new Set();

async function docker(...args) {
  try {
    return (await exec("docker", args, { timeout: 90_000 })).stdout.trim();
  } catch {
    throw new Error(`OpenBao fixture Docker operation failed: ${args[0]}`);
  }
}

async function stop(name) {
  await docker("stop", name);
  running.delete(name);
}

async function eventually(description, operation, timeout = 15_000) {
  const until = performance.now() + timeout;
  do {
    try {
      const value = await operation();
      if (value) return value;
    } catch { /* The fixture is starting or reauthenticating. */ }
    await delay(250);
  } while (performance.now() < until);
  throw new Error(`Timed out waiting for ${description}`);
}

async function startServer(label, data) {
  const name = `${prefix}-${label}`;
  await docker("run", "--rm", "-d", "--name", name, "--publish", "127.0.0.1::8200",
    "--user", `${process.getuid()}:${process.getgid()}`, "--entrypoint", "/bin/bao",
    "-v", `${root}:/fixture`, "-v", `${data}:/data`, image, "server", "-config=/fixture/server.hcl");
  running.add(name);
  const port = (await docker("port", name, "8200/tcp")).split(":").at(-1);
  const baseURL = `http://127.0.0.1:${port}`;
  await eventually("OpenBao HTTP listener", async () => {
    const response = await fetch(`${baseURL}/v1/sys/health`, { signal: AbortSignal.timeout(1_000) });
    await response.body?.cancel();
    return [200, 501, 503].includes(response.status);
  });
  return { name, baseURL };
}

async function api(server, route, body, token) {
  const response = await fetch(`${server.baseURL}/v1/${route}`, {
    method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(5_000),
    headers: { "Content-Type": "application/json", ...(token ? { "X-Vault-Token": token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`OpenBao fixture request failed (${response.status})`);
  }
  return response.status === 204 ? undefined : response.json();
}

try {
  const data = join(root, "source");
  const backup = join(root, "backup");
  const recovered = join(root, "restored");
  await mkdir(data, { mode: 0o700 });
  await writeFile(join(root, "server.hcl"), `disable_mlock = true
storage "file" {
  path = "/data"
}
listener "tcp" {
  address = "0.0.0.0:8200"
  tls_disable = true
}
`);
  const source = await startServer("source", data);
  const { keys, root_token: admin } = await api(source, "sys/init", { secret_shares: 1, secret_threshold: 1 });
  await api(source, "sys/unseal", { key: keys[0] });
  const identity = { issuer: "https://id.example", tenantId: "org-recovery", subject: "fixture" };
  const path = `${organizationModelSecretPrefix(identity)}/provider`;
  const key = randomUUID();
  await api(source, "sys/mounts/models", { type: "kv", options: { version: "2" } }, admin);
  await api(source, `models/data/${path}`, { data: { apiKey: key } }, admin);
  await api(source, "sys/policies/acl/executor", { policy: `path "models/data/${path}" { capabilities = ["read"] }` }, admin);
  await api(source, "sys/auth/approle", { type: "approle" }, admin);
  await api(source, "auth/approle/role/executor", { token_policies: ["executor"], token_ttl: "4s", token_max_ttl: "9s" }, admin);
  const role = await api(source, "auth/approle/role/executor/role-id", undefined, admin);
  const secret = await api(source, "auth/approle/role/executor/secret-id", {}, admin);
  await writeFile(join(root, "role-id"), role.data.role_id, { mode: 0o600 });
  await writeFile(join(root, "secret-id"), secret.data.secret_id, { mode: 0o600 });
  await stop(source.name);

  const startedAt = performance.now();
  await cp(data, backup, { recursive: true });
  await cp(backup, recovered, { recursive: true });
  const restored = await startServer("restored", recovered);
  const { sealed, initialized } = await api(restored, "sys/seal-status");
  assert.ok(sealed && initialized, "Restored storage must be initialized and sealed");
  await api(restored, "sys/unseal", { key: keys[0] });
  await writeFile(join(root, "agent.hcl"), `vault {
  address = "http://127.0.0.1:8200"
}
auto_auth {
  method "approle" {
    config = {
      role_id_file_path = "/fixture/role-id"
      secret_id_file_path = "/fixture/secret-id"
      remove_secret_id_file_after_reading = false
    }
  }
  sink "file" {
    config = {
      path = "/fixture/token"
      mode = 0600
    }
  }
}
`);
  const agent = `${prefix}-agent`;
  await docker("run", "--rm", "-d", "--name", agent, "--network", `container:${restored.name}`,
    "--user", `${process.getuid()}:${process.getgid()}`, "--entrypoint", "/bin/bao",
    "-v", `${root}:/fixture`, image, "agent", "-config=/fixture/agent.hcl");
  running.add(agent);
  const tokenFile = join(root, "token");
  const client = new OpenBaoModelClient({ baseURL: restored.baseURL, mount: "models", tokenFile }, fetch, { NODE_ENV: "test" });
  const readKey = () => runWithServiceTenant(identity, () => client.readApiKey({ name: "provider", version: 1 }));
  await eventually("restored credential read", async () => (await readKey()) === key);
  const restoredMs = Math.round(performance.now() - startedAt);
  const firstToken = await readFile(tokenFile, "utf8");
  await eventually("OpenBao Agent token renewal", async () => {
    const response = await api(restored, "auth/token/lookup-self", undefined, firstToken.trim());
    return Number(response.data.last_renewal_time) > Number(response.data.creation_time);
  });
  await eventually("OpenBao Agent token replacement and credential read", async () =>
    (await readFile(tokenFile, "utf8")) !== firstToken && (await readKey()) === key, 30_000);
  console.log(`OpenBao recovery passed in ${restoredMs} ms. KV v2, token renewal and reauthentication verified.`);
} finally {
  try {
    const failures = [];
    for (const name of [...running].reverse()) {
      try { await stop(name); }
      catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "OpenBao fixture cleanup failed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
