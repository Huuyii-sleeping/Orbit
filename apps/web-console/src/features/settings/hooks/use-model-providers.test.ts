import { beforeEach, expect, it, vi } from "vitest";
import { useModelProviders } from "./use-model-providers";
import { fetchModelProviders } from "../../../api/model-connections";

const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0, effect: undefined as undefined | (() => (() => void)) }));
vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [hooks.values[index], (value: unknown) => { hooks.values[index] = typeof value === "function" ? value(hooks.values[index]) : value; }];
  },
  useEffect: (effect: () => (() => void)) => { hooks.effect = effect; },
}));
vi.mock("../../../api/model-connections", () => ({ fetchModelProviders: vi.fn() }));
const render = () => { hooks.cursor = 0; return useModelProviders(); };
const settle = async () => { for (let index = 0; index < 5; index++) await Promise.resolve(); };
const providers = [{ id: "deepseek", name: "DeepSeek", requiresBaseUrl: false }];
beforeEach(() => { hooks.values = []; hooks.cursor = 0; vi.resetAllMocks(); });

it("失败明确展示，可重试并采用服务端目录", async () => {
  vi.mocked(fetchModelProviders).mockRejectedValueOnce(new Error("service offline")).mockResolvedValueOnce(providers);
  expect(render().loading).toBe(true);
  const cleanup = hooks.effect!();
  await settle();
  expect(render()).toMatchObject({ providers: [], loading: false, error: "service offline" });
  render().retry();
  expect(hooks.values[3]).toBe(1);
  cleanup();
  render();
  const retriedCleanup = hooks.effect!();
  expect(render()).toMatchObject({ loading: true, error: "" });
  await settle();
  expect(render()).toMatchObject({ providers, loading: false, error: "" });
  retriedCleanup();
});

it("卸载或重试后，迟到的请求不能覆盖新的目录状态", async () => {
  let resolve!: (value: typeof providers) => void;
  vi.mocked(fetchModelProviders).mockReturnValueOnce(new Promise((done) => { resolve = done; })).mockResolvedValueOnce(providers);
  render();
  const staleCleanup = hooks.effect!();
  staleCleanup();
  render();
  const cleanup = hooks.effect!();
  await settle();
  resolve([{ id: "stale", name: "stale", requiresBaseUrl: false }]);
  await settle();
  expect(render().providers).toEqual(providers);
  cleanup();
});
