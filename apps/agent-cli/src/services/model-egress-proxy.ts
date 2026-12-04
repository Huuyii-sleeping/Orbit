import { createServer, type ClientRequest, type IncomingMessage } from "node:http";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { ORGANIZATION_MODEL_LIMITS as limits } from "@orbit/runtime-contracts";
import { assertPublicModelURL, createPublicModelRequest } from "./model-egress.js";
import { ModelExecutionError } from "./model-execution-error.js";
import { ModelSecretRedactor } from "./model-secret-redactor.js";
import { StringDecoder } from "node:string_decoder";

/** Mastra Gateway 暂无 fetch 注入端口；按次创建回环代理，保留原生 SDK 协议与受控出口。 */
export async function createModelEgressProxy(options: {
  baseURL: string; provider: string; apiKey: string; signal: AbortSignal;
  /** 仅测试可注入连接器，生产装配始终使用验证 DNS 的标准 TLS 连接器。 */
  transport?: ReturnType<typeof createPublicModelRequest>;
}) {
  const target = assertPublicModelURL(options.baseURL); const transport = options.transport ?? createPublicModelRequest();
  const capability = `/${randomBytes(32).toString("hex")}`;
  const requests = new Set<ClientRequest>(); let failure: ModelExecutionError | undefined; let accepted = false;
  let upstreamStatus: number | undefined;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (accepted || options.signal.aborted || req.method !== "POST" || !url.pathname.startsWith(`${capability}/`)) throw new ModelExecutionError("MODEL_EGRESS_DENIED");
      accepted = true;
      const suffix = url.pathname.slice(capability.length);
      const upstreamURL = new URL(`${target.href.replace(/\/$/, "")}${suffix}`);
      if (upstreamURL.origin !== target.origin || !upstreamURL.pathname.startsWith(`${target.pathname.replace(/\/$/, "")}/`)) throw new ModelExecutionError("MODEL_EGRESS_DENIED");
      // Gemini 的 SSE 参数不含密钥；其他 query 一律不转发，SDK 只持有占位密钥。
      if (options.provider === "google" && url.searchParams.get("alt") === "sse") upstreamURL.searchParams.set("alt", "sse");
      const body: Buffer[] = []; let bytes = 0;
      for await (const chunk of req) { bytes += chunk.length; if (bytes > 65_536) throw new ModelExecutionError("MODEL_INPUT_LIMIT"); body.push(Buffer.from(chunk)); }
      if (options.signal.aborted) throw new ModelExecutionError("MODEL_CANCELLED");
      const auth = options.provider === "anthropic" ? { "x-api-key": options.apiKey, "anthropic-version": "2023-06-01" }
        : options.provider === "google" ? { "x-goog-api-key": options.apiKey } : { Authorization: `Bearer ${options.apiKey}` };
      const upstream = transport.request(upstreamURL, { method: "POST", signal: options.signal,
        headers: { ...auth, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "Accept-Encoding": "identity" } });
      requests.add(upstream);
      const response = once(upstream, "response") as Promise<[IncomingMessage]>;
      upstream.end(Buffer.concat(body));
      const [reply] = await response;
      upstreamStatus = reply.statusCode;
      const contentType = reply.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (reply.statusCode !== 200 || reply.headers["content-encoding"] && reply.headers["content-encoding"] !== "identity") {
        reply.destroy(); throw new ModelExecutionError("MODEL_UPSTREAM_ERROR");
      }
      if (contentType !== "application/json" && contentType !== "text/event-stream") { reply.destroy(); throw new ModelExecutionError("MODEL_UPSTREAM_ERROR"); }
      res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "no-store" });
      let received = 0;
      const redactor = new ModelSecretRedactor(options.apiKey); const decoder = new StringDecoder("utf8");
      for await (const chunk of reply) {
        received += chunk.length;
        if (received > limits.responseBytes) throw new ModelExecutionError("MODEL_RESPONSE_LIMIT");
        const safe = redactor.push(decoder.write(chunk));
        if (safe && !res.write(safe)) await once(res, "drain", { signal: options.signal });
      }
      res.end(redactor.push(decoder.end()) + redactor.finish());
      requests.delete(upstream);
    } catch (error) {
      failure = error instanceof ModelExecutionError ? error : new ModelExecutionError(options.signal.aborted ? "MODEL_CANCELLED" : "MODEL_UPSTREAM_ERROR");
      for (const request of requests) request.destroy(); requests.clear();
      if (!res.headersSent && !res.destroyed) { res.writeHead(502, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { code: failure.code, message: failure.message } })); }
      else res.destroy();
    }
  });
  const closeSockets = () => { for (const request of requests) request.destroy(); requests.clear(); server.closeAllConnections(); transport.close(); };
  options.signal.addEventListener("abort", closeSockets, { once: true });
  server.headersTimeout = 5_000; server.requestTimeout = 10_000; server.maxConnections = 2;
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new ModelExecutionError();
  return { baseURL: `http://127.0.0.1:${address.port}${capability}`, failure: () => failure,
    upstreamStatus: () => upstreamStatus,
    close: async () => { options.signal.removeEventListener("abort", closeSockets); closeSockets(); await new Promise<void>((resolve) => server.close(() => resolve())); } };
}
