import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getOrCreateMastraRuntime,
  shutdownMastraRuntime,
} from "../../../../src/mastra/instance/factory.js";

let root = "";

afterEach(async () => {
  if (root) {
    await shutdownMastraRuntime({ root });
    await rm(root, { recursive: true, force: true });
  }
  root = "";
  vi.restoreAllMocks();
});

describe("mastra/instance/factory", () => {
  it("returns one shared initialized Mastra instance per runtime namespace", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-mastra-factory-"));

    const warn = vi.spyOn(console, "warn");
    const first = await getOrCreateMastraRuntime({ root });
    const second = await getOrCreateMastraRuntime({ root });

    expect(second).toBe(first);
    await expect(first.storage.getStore("workflows")).resolves.toBeTruthy();
    expect(first.mastra.getMemory("orbit-message-history")).toBe(first.memory);

    await shutdownMastraRuntime({ root });
    expect(warn.mock.calls.filter((args) => String(args[0]).includes("Failed to checkpoint WAL"))).toEqual([]);
    const recreated = await getOrCreateMastraRuntime({ root });
    expect(recreated).not.toBe(first);
    await shutdownMastraRuntime({ root });
    expect(warn.mock.calls.filter((args) => String(args[0]).includes("Failed to checkpoint WAL"))).toEqual([]);
  });
});
