import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, request } from "node:https";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";
import { ModelExecutionError } from "./model-execution-error.js";

function publicAddress(raw: string): boolean {
  try {
    const address = ipaddr.parse(raw);
    if (address.range() !== "unicast") return false;
    // 不把尚未分配的 IPv6、映射/转换/隧道地址当成普通公网单播。
    return address.kind() === "ipv4" || address.match(ipaddr.parseCIDR("2000::/3"));
  } catch { return false; }
}

/** 同时在配置解析与实际出站连接检查，URL 规范化可识别十六进制/整数 IPv4。 */
export function assertPublicModelURL(raw: string): URL {
  try {
    const url = new URL(raw); const host = url.hostname.replace(/^\[|\]$/g, "");
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash
      || (isIP(host) ? !publicAddress(host) : !host.includes(".") || /(?:^|\.)(localhost|local|internal)$/.test(host))) throw new Error();
    return url;
  } catch { throw new ModelExecutionError("MODEL_EGRESS_DENIED"); }
}

/** 返回的地址直接交给 socket lookup 回调，避免“检查一次、连接时再次 DNS”的竞态。 */
export async function publicModelAddresses(host: string, resolve: (host: string) => Promise<Array<{ address: string; family: number }>> = (host) => lookup(host, { all: true, verbatim: true })) {
  try {
    const addresses = await resolve(host);
    if (!addresses.length || addresses.length > 32 || addresses.some((entry) => isIP(entry.address) !== entry.family || !publicAddress(entry.address))) throw new Error();
    return addresses;
  } catch { throw new ModelExecutionError("MODEL_EGRESS_DENIED"); }
}

/** 连接仅使用经验证的地址；保持原 hostname 做 SNI/TLS 证书验证，不使用环境代理。 */
export function createPublicModelRequest() {
  const secureLookup: LookupFunction = (hostname, options, callback) => {
    void publicModelAddresses(hostname).then((entries) => {
      if (typeof options === "object" && "all" in options && options.all) callback(null, entries);
      else { const entry = entries.find((entry) => !options.family || entry.family === options.family) ?? entries[0]!; callback(null, entry.address, entry.family); }
    }, () => callback(new ModelExecutionError("MODEL_EGRESS_DENIED"), "", 0));
  };
  const agent = new Agent({ keepAlive: false, maxSockets: 1, lookup: secureLookup });
  return { request: (url: URL, options: Parameters<typeof request>[1]) => request(assertPublicModelURL(url.href), { ...options, agent, rejectUnauthorized: true }),
    close: () => agent.destroy() };
}
