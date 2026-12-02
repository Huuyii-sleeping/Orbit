import { createClient, LibsqlError } from "@libsql/client";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveMastraRuntimePaths } from "./paths.js";

/** 为持久化 SaaS 宿主独占本机运行目录，进程退出时由系统释放连接锁。 */
export async function acquireRuntimeDirectoryLock(): Promise<() => void> {
  const { runtimeRoot } = resolveMastraRuntimePaths();
  await mkdir(runtimeRoot, { recursive: true });
  const lockFile = join(await realpath(runtimeRoot), "agent-runtime-lock.sqlite");
  const client = createClient({ url: pathToFileURL(lockFile).href, timeout: 0 });
  try {
    // 独立数据库的写事务只用于持锁，避免占用实际运行数据库的写入连接。
    await client.execute("BEGIN IMMEDIATE");
  } catch (error) {
    client.close();
    if (error instanceof LibsqlError && error.code === "SQLITE_BUSY") {
      throw new Error("Agent runtime directory is already in use", { cause: error });
    }
    throw error;
  }
  return () => client.close();
}
