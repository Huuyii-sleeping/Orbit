import { afterEach, expect, it, vi } from "vitest";
import type { WorkflowDraftValidation } from "@orbit/workflow-core";
import { useSopListValidation } from "./use-sop-list-validation";

const harness = vi.hoisted(() => ({ values: [] as unknown[], effects: [] as Array<() => unknown>, cursor: 0, fetch: vi.fn() }));
vi.mock("../../../api/index", () => ({ fetchSopValidations: harness.fetch }));
vi.mock("react", () => ({
  useCallback: (fn: unknown) => fn,
  useEffect: (fn: () => unknown) => { harness.effects.push(fn); },
  useState: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.values)) harness.values[index] = initial;
    return [harness.values[index], (next: unknown) => { harness.values[index] = typeof next === "function" ? next(harness.values[index]) : next; }];
  },
}));
afterEach(() => { harness.values = []; harness.effects = []; vi.resetAllMocks(); });
const render = (active = true) => { harness.cursor = 0; harness.effects = []; return useSopListValidation(active, []); };

it("一次批量请求读取服务端校验，失败可见且允许重试", async () => {
  harness.fetch.mockRejectedValueOnce(new Error("Failed to fetch"));
  render(); harness.effects[0]!(); await Promise.resolve(); await Promise.resolve();
  expect(render().state).toBe("error");
  expect(render().message).toContain("连接");
  const items: WorkflowDraftValidation[] = [{ workflowId: "w", revision: 2, result: { ok: true, errors: [], warnings: [], diagnostics: [] } }];
  harness.fetch.mockResolvedValue(items);
  render().refresh(); render(); harness.effects[0]!(); await Promise.resolve(); await Promise.resolve();
  expect(render()).toMatchObject({ state: "ready", items });
  expect(harness.fetch).toHaveBeenCalledTimes(2);
});

it("离开列表或草稿变化后，迟到校验响应不覆盖新状态", async () => {
  let resolve!: (items: WorkflowDraftValidation[]) => void;
  harness.fetch.mockReturnValue(new Promise((done) => { resolve = done; }));
  render(); const cleanup = harness.effects[0]!() as () => void;
  cleanup(); resolve([{ workflowId: "old", revision: 0, result: { ok: true, errors: [], warnings: [], diagnostics: [] } }]);
  await Promise.resolve();
  expect(render().items).toEqual([]);
  render(false); harness.effects[0]!();
  expect(harness.fetch).toHaveBeenCalledTimes(1);
});
