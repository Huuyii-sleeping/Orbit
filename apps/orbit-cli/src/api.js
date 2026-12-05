import { UsageError } from "./input.js";

/** 连接 Orbit 产品 API，保留服务端的 HTTP 状态与业务错误。 */
export function createApiClient(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new UsageError("请通过 ORBIT_URL 或 --url 指定有效的 Orbit HTTP 地址。");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new UsageError("Orbit 地址必须是 HTTP 或 HTTPS URL，且不能包含凭据、查询参数或片段。");
  }
  const base = url.href.replace(/\/+$/, "");

  return async (path, method = "GET", body = undefined) => {
    let response;
    let raw;
    try {
      response = await fetch(`${base}/api/${path}`, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
        headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      raw = await response.text();
    } catch (error) {
      const reason = error.cause?.code ?? error.message;
      throw new Error(`无法完成对 Orbit (${url.host}) 的请求：${reason}。`);
    }

    let result;
    try {
      result = JSON.parse(raw);
    } catch {
      throw new Error(`HTTP ${response.status}：Orbit 返回了非 JSON 响应。请检查连接地址。`);
    }
    if (!response.ok || result?.ok === false) {
      const message = result?.error?.message ?? result?.message ?? result?.error;
      const code = result?.error?.code;
      const detail = Array.isArray(message) ? message.join("；") : message;
      throw new Error([`HTTP ${response.status}`, code, typeof detail === "string" ? detail : response.statusText].filter(Boolean).join(" · "));
    }
    return result;
  };
}
