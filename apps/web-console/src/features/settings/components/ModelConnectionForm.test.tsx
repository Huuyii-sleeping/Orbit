import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelProviderSelect } from "./ModelProviderSelect";
import { ModelConnectionForm } from "./ModelConnectionForm";
import { useModelProviders } from "../hooks/use-model-providers";
import { createModelConnection, updateModelConnection } from "../../../api/model-connections";

const providers = [
  { id: "anthropic", name: "Anthropic", requiresBaseUrl: false },
  { id: "deepseek", name: "DeepSeek", defaultBaseUrl: "https://api.deepseek.com", requiresBaseUrl: false },
  { id: "google", name: "Google", requiresBaseUrl: false },
  { id: "openai", name: "OpenAI", requiresBaseUrl: false },
  { id: "cloudflare-workers-ai", name: "Cloudflare Workers AI", requiresBaseUrl: true },
  { id: "netlify", name: "Netlify", requiresBaseUrl: false, unavailableReason: "需要 Gateway" },
  { id: "openai-compatible", name: "其他服务 · OpenAI 兼容", requiresBaseUrl: true },
];
vi.mock("../hooks/use-model-providers", () => ({ useModelProviders: vi.fn() }));
const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [
      hooks.values[index],
      (value: unknown) => {
        hooks.values[index] = value;
      },
    ];
  },
}));
vi.mock("../../../api/model-connections", () => ({
  createModelConnection: vi.fn(),
  updateModelConnection: vi.fn(),
}));
beforeEach(() => {
  hooks.values = [];
  hooks.cursor = 0;
  vi.clearAllMocks();
  vi.mocked(useModelProviders).mockReturnValue({ providers, loading: false, error: "", retry: vi.fn() });
});

// 通过字段 ID 找到交互入口，验证用户输入生成的实际请求。
function find(element: any, key: string, value: unknown): any {
  if (!element || typeof element !== "object") return;
  if (element.props?.[key] === value || (key === "type" && element.type === value)) return element;
  for (const child of [element.props?.children].flat(Infinity)) {
    const found = find(child, key, value);
    if (found) return found;
  }
}

describe("模型接入方式", () => {
  it("显示服务端目录，不默认选中兼容接口", () => {
    const html = renderToStaticMarkup(
      <ModelConnectionForm onSaved={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(html).toContain("接入方式");
    expect(html).toContain('value="" selected=""');
    for (const format of ["其他服务 · OpenAI 兼容", "Anthropic", "Google", "DeepSeek"])
      expect(html).toContain(format);
    expect(html).not.toContain("供应商 ID");
    expect(html).toContain("连接名称（可选）");
  });

  it("编辑预填配置，密钥不回显，留空提交以保留现有密钥", async () => {
    const connection = { id: "1", reference: "connection:revision-1", name: "翻译", provider: "openai-compatible", modelId: "model-old", baseUrl: "https://example.com/v1", hasApiKey: true, createdAt: 1 };
    const onSaved = vi.fn();
    vi.mocked(updateModelConnection).mockResolvedValue({ ...connection, reference: "connection:revision-2" });
    const render = () => { hooks.cursor = 0; return ModelConnectionForm({ connection, onSaved, onCancel: vi.fn() }); };
    expect(find(render(), "id", "connection-model").props.value).toBe("model-old");
    expect(find(render(), "id", "connection-key").props.value).toBe("");
    find(render(), "id", "connection-model").props.onChange({ target: { value: "model-new" } });
    await find(render(), "data-action", "save-connection").props.onClick();
    expect(updateModelConnection).toHaveBeenCalledWith("1", { name: "翻译", provider: "openai-compatible", modelId: "model-new", baseUrl: connection.baseUrl, apiKey: undefined, reference: connection.reference, clearApiKey: false });
    expect(createModelConnection).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalled();
  });

  it.each(["openai-compatible", "anthropic", "google", "deepseek", "openai"])(
    "%s 仍交由 Mastra 内置供应商解析，空备注使用模型 ID",
    async (provider) => {
      const onSaved = vi.fn();
      vi.mocked(createModelConnection).mockResolvedValue({
        id: "1",
        reference: "connection:1",
        name: "my-model",
        provider,
        modelId: "my-model",
        hasApiKey: true,
        createdAt: 1,
      });
      const render = () => {
        hooks.cursor = 0;
        return ModelConnectionForm({ onSaved, onCancel: vi.fn() });
      };
      find(render(), "type", ModelProviderSelect).props.onChange(provider);
      for (const [id, value] of [
        ["connection-model", "my-model"],
        ["connection-url", "https://example.com/v1"],
        ["connection-key", "test-key"],
      ]) {
        find(render(), "id", id).props.onChange({ target: { value } });
      }
      await find(render(), "data-action", "save-connection").props.onClick();
      expect(createModelConnection).toHaveBeenCalledWith({
        name: "my-model",
        provider,
        modelId: "my-model",
        baseUrl: "https://example.com/v1",
        apiKey: "test-key",
      });
      expect(onSaved).toHaveBeenCalled();
      expect(find(render(), "id", "connection-key").props.value).toBe("");
    },
  );
  it("原生 DeepSeek 留空地址由框架解析，目录中的新供应商无需前端硬编码", async () => {
    const render = () => { hooks.cursor = 0; return ModelConnectionForm({ onSaved: vi.fn(), onCancel: vi.fn() }); };
    hooks.values[1] = "deepseek";
    find(render(), "id", "connection-model").props.onChange({ target: { value: "deepseek-flash" } });
    expect(find(render(), "id", "connection-url").props.placeholder).toContain("https://api.deepseek.com");
    await find(render(), "data-action", "save-connection").props.onClick();
    expect(createModelConnection).toHaveBeenCalledWith(expect.objectContaining({ provider: "deepseek", baseUrl: undefined }));
  });

  it.each(["", "netlify", "missing-provider", "cloudflare-workers-ai", "openai-compatible"])("%s 缺少接入方式或必填地址时禁止保存", async (provider) => {
    hooks.values[1] = provider;
    const render = () => { hooks.cursor = 0; return ModelConnectionForm({ onSaved: vi.fn(), onCancel: vi.fn() }); };
    find(render(), "id", "connection-model").props.onChange({ target: { value: "test-model" } });
    await find(render(), "data-action", "save-connection").props.onClick();
    expect(createModelConnection).not.toHaveBeenCalled();
    expect(find(render(), "role", "alert")).toBeDefined();
  });

  it("目录加载和失败期间禁用保存，避免使用旧静态选项", () => {
    for (const state of [{ loading: true, error: "" }, { loading: false, error: "offline" }]) {
      hooks.cursor = 0;
      vi.mocked(useModelProviders).mockReturnValue({ providers: [], retry: vi.fn(), ...state });
      const element = ModelConnectionForm({ onSaved: vi.fn(), onCancel: vi.fn() });
      expect(find(element, "data-action", "save-connection").props.disabled).toBe(true);
    }
  });

});
