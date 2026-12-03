import { createClient } from "@libsql/client";
import path from "node:path";
import { Mastra } from "@mastra/core/mastra";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { NoOpObservability } from "@mastra/core/observability";
import { LibSQLStore } from "@mastra/libsql";
import { isLocalPersistenceEnabled } from "../../config/runtime-config.js";
import { MASTRA_AGENT_REGISTRY } from "../agents/index.js";
import { createOrbitMastraMemory, ORBIT_MASTRA_MEMORY_KEY } from "../memory/index.js";
import { ensureMastraRuntimePaths, resolveMastraRuntimePaths, type MastraRuntimePaths } from "../storage/paths.js";
import { MASTRA_TOOL_REGISTRY } from "../tools/index.js";
import { MASTRA_WORKFLOW_REGISTRY } from "../workflows/index.js";
import { installWorkflowSnapshotBudget } from "../storage/workflow-snapshot-budget.js";

export type SharedMastraRuntime = {
  mastra: Mastra;
  storage: LibSQLStore;
  memory: ReturnType<typeof createOrbitMastraMemory>;
  paths: MastraRuntimePaths;
  persistenceEnabled: boolean;
};

type MastraRuntimeOptions = {
  root?: string;
  persistenceEnabled?: boolean;
};

const runtimes = new Map<string, Promise<SharedMastraRuntime>>();

function runtimeKey(options: MastraRuntimeOptions): string {
  return `${path.resolve(options.root ?? process.cwd())}:${options.persistenceEnabled ?? isLocalPersistenceEnabled()}`;
}

/** 创建或复用进程级共享 Mastra Instance。 */
export function getOrCreateMastraRuntime(options: MastraRuntimeOptions = {}): Promise<SharedMastraRuntime> {
  const key = runtimeKey(options);
  const current = runtimes.get(key);
  if (current) return current;
  const created = createMastraRuntime(options).catch((error) => {
    runtimes.delete(key);
    throw error;
  });
  runtimes.set(key, created);
  return created;
}

/** 关闭指定 namespace 的共享实例，并允许后续重新创建。 */
export async function shutdownMastraRuntime(options: MastraRuntimeOptions = {}): Promise<void> {
  const key = runtimeKey(options);
  const current = runtimes.get(key);
  if (!current) return;
  runtimes.delete(key);
  const runtime = await current;
  await runtime.mastra.shutdown();
}

async function createMastraRuntime(options: MastraRuntimeOptions): Promise<SharedMastraRuntime> {
  const paths = resolveMastraRuntimePaths(options.root);
  const persistenceEnabled = options.persistenceEnabled ?? isLocalPersistenceEnabled();
  if (persistenceEnabled) await ensureMastraRuntimePaths(paths);
  const client = createClient({ url: persistenceEnabled ? paths.databaseUrl : ":memory:", timeout: 5_000 });
  // 同一连接负责框架存储与数据库触发器，避免额外 DDL 连接造成关闭时 journal 切换锁冲突。
  const storage = new LibSQLStore({ id: "orbit-mastra-storage-v1", client });
  try {
    for (const pragma of ["journal_mode=WAL", "busy_timeout=5000", "synchronous=NORMAL", "temp_store=MEMORY", "cache_size=-16000", "mmap_size=134217728"]) {
      await client.execute(`PRAGMA ${pragma}`);
    }
    await storage.init();
    if (persistenceEnabled) await installWorkflowSnapshotBudget(client);
  } catch (error) {
    await storage.close();
    throw error;
  }
  const memory = createOrbitMastraMemory(storage);
  const mastra = new Mastra({
    agents: MASTRA_AGENT_REGISTRY,
    workflows: MASTRA_WORKFLOW_REGISTRY,
    tools: MASTRA_TOOL_REGISTRY,
    memory: { [ORBIT_MASTRA_MEMORY_KEY]: memory },
    storage,
    logger: new ConsoleLogger({ name: "orbit-agent-runtime", level: LogLevel.WARN }),
    observability: new NoOpObservability(),
  });
  return { mastra, storage, memory, paths, persistenceEnabled };
}
