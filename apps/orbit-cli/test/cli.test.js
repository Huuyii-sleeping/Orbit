import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const entry = fileURLToPath(new URL("../src/main.js", import.meta.url));

test("help and invalid input work without a configured server", async () => {
  const env = { ...process.env, ORBIT_URL: "invalid" };
  assert.match((await exec(process.execPath, [entry, "sop", "--help"], { env })).stdout, /orbit sop run/);
  await assert.rejects(exec(process.execPath, [entry, "sop", "run", "example", "--draft", "--version", "v1"], { env }), {
    code: 2,
    stdout: "",
    stderr: /--draft.*--version/,
  });
  await assert.rejects(exec(process.execPath, [entry, "session", "show", ".."], { env }), {
    code: 2,
    stdout: "",
    stderr: /ID/,
  });
});

test("publishes against the requested revision and surfaces BFF errors separately from JSON output", async (t) => {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/api/sops/workflow%3Anightly/publish");
    assert.deepEqual(JSON.parse(Buffer.concat(chunks)), { expectedRevision: 3 });
    res.writeHead(409, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: { code: "SOP_REVISION_CONFLICT", message: "草稿已更新" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  await assert.rejects(exec(process.execPath, [entry, "sop", "publish", "workflow:nightly", "--revision", "3", "--url", url]), {
    code: 1,
    stdout: "",
    stderr: /HTTP 409.*SOP_REVISION_CONFLICT.*草稿已更新/,
  });
});
