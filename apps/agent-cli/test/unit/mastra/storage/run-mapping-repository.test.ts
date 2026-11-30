import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MastraRunMappingRepository } from "../../../../src/mastra/storage/run-mapping-repository.js";

let root = "";

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

describe("mastra/storage/run-mapping-repository", () => {
  it("Agent 和 Workflow 两个仓库实例交替并发写入后，重建仍保留全部映射", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-mastra-shared-map-"));
    const agent = new MastraRunMappingRepository({ root });
    const workflow = new MastraRunMappingRepository({ root });
    await Promise.all([agent.list(), workflow.list()]);
    for (let index = 0; index < 3; index++) {
      await Promise.all([agent.bind({ domain: "agent", productRunId: `agent-${index}`, mastraRunId: `native-agent-${index}`, adapterVersion: "v1" }),
        workflow.bind({ domain: "workflow", productRunId: `workflow-${index}`, mastraRunId: `native-workflow-${index}`, adapterVersion: "v1" })]);
    }
    expect(await new MastraRunMappingRepository({ root }).list()).toHaveLength(6);
    expect(await agent.list("workflow")).toHaveLength(3);
    expect(await workflow.list("agent")).toHaveLength(3);
  });

  it("persists immutable product-to-Mastra run mappings across repository instances", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-mastra-run-map-"));
    const first = new MastraRunMappingRepository({ root });

    const bound = await first.bind({
      domain: "agent",
      productRunId: "product-run-1",
      mastraRunId: "mastra-run-1",
      adapterVersion: "adapter-v1",
    });
    await expect(first.bind({
      domain: "agent",
      productRunId: "product-run-1",
      mastraRunId: "mastra-run-2",
      adapterVersion: "adapter-v1",
    })).rejects.toThrow("不可变");

    const restored = await new MastraRunMappingRepository({ root }).get("agent", "product-run-1");
    expect(restored).toEqual(bound);
  });
});
