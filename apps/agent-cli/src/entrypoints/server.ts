import * as process from "node:process";
import { assertAgentServiceListenAddress, resolveAgentServiceToken, type AgentServiceAuthOptions } from "@orbit/service-auth";
import { pathToFileURL } from "node:url";
import type { AddressInfo } from "node:net";
import { AgentService } from "../service-api/index.js";
import { createAgentAppRuntime, type AgentAppRuntimeDeps } from "../bootstrap/app-runtime.js";
import { AgentHost } from "../host/agent-host.js";
import { resolveAgentHttpHost, resolveAgentHttpPort } from "../service-api/config.js";
import { createNestAgentHttpServer } from "../nest/server.js";
import { createMastraAgentService } from "../bootstrap/mastra-service.js";
import { getDefaultModel } from "../config/config.js";
import { resolveAgentDeploymentMode, type AgentDeploymentMode } from "../nest/agent-tenant.middleware.js";
import { isLocalPersistenceEnabled } from "../config/runtime-config.js";
import { acquireRuntimeDirectoryLock } from "../mastra/storage/runtime-directory-lock.js";
import { shutdownMastraRuntime } from "../mastra/instance/factory.js";

/** CLI/daemon 宿主真正需要的最小 HTTP server 生命周期接口。 */
export type AgentServerLike = {
  once(event: "error", listener: (error: Error) => void): unknown;
  once(event: "close", listener: () => void): unknown;
  listen(port: number, host: string, callback: () => void): unknown;
  close(callback?: (error?: Error) => void): unknown;
  closeAllConnections?(): void;
  closeIdleConnections?(): void;
  address?(): AddressInfo | string | null;
};

export type RunServerOptions = AgentServiceAuthOptions & {
  /** HTTP 租户边界；生产强制 SaaS。 */
  mode?: AgentDeploymentMode;
  /** 监听 IP；缺省只监听本机。 */
  bindAddress?: string;
  /** daemon 自己处理进程信号时关闭 Nest 的重复处理。 */
  enableShutdownHooks?: boolean;
  service?: AgentService;
  host?: AgentHost;
  app?: AgentAppRuntimeDeps;
  serverFactory?: (service: AgentService) => AgentServerLike | Promise<AgentServerLike>;
  port?: number;
  output?: NodeJS.WritableStream;
};

export async function runServer(options: RunServerOptions = {}): Promise<AgentServerLike> {
  const agentServiceToken = resolveAgentServiceToken(options);
  const mode = resolveAgentDeploymentMode(options.mode);
  if (mode === "saas" && !agentServiceToken) throw new Error("SaaS Agent requires service credentials");
  const bindAddress = options.bindAddress ?? resolveAgentHttpHost();
  assertAgentServiceListenAddress(bindAddress, agentServiceToken);
  const releaseRuntime = mode === "saas" && isLocalPersistenceEnabled() ? await acquireRuntimeDirectoryLock() : undefined;
  let server: AgentServerLike | undefined;
  try {
    let service = options.service;
    if (!service) {
      const host = options.host ?? new AgentHost();
      await host.initialize();
      // HTTP 工作台允许先启动再配置连接；未选择模型时在执行前明确报错。
      service = await createMastraAgentService(options.app ?? createAgentAppRuntime({ model: getDefaultModel() }), host, {
        recoverOrganizationWorkflows: mode === "saas",
      });
    }
    const http = options.serverFactory
      ? await options.serverFactory(service)
      : await createNestAgentHttpServer(service, {
        enableShutdownHooks: options.enableShutdownHooks ?? true, agentServiceToken, mode, releaseRuntime,
      });
    server = http;
    if (options.serverFactory && releaseRuntime) http.once("close", releaseRuntime);
    const targetPort = options.port ?? resolveAgentHttpPort();
    const output = options.output ?? process.stdout;
    await new Promise<void>((resolve, reject) => {
      http.once("error", reject);
      http.listen(targetPort, bindAddress, () => resolve());
    });
    const urlHost = bindAddress.includes(":") ? `[${bindAddress}]` : bindAddress;
    output.write(`agent service listening on http://${urlHost}:${targetPort}\n`);
    return http;
  } catch (error) {
    if (releaseRuntime) {
      try {
        if (server) {
          const failedServer = server;
          await new Promise<void>((resolve, reject) => failedServer.close((failure) => failure ? reject(failure) : resolve()));
        } else {
          await shutdownMastraRuntime();
        }
        releaseRuntime();
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], "Agent startup and cleanup failed");
      }
    }
    throw error;
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  return Boolean(entry && import.meta.url === pathToFileURL(entry).href);
}

if (isDirectRun()) {
  runServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
