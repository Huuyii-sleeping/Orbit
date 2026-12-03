import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

/** 为小型运行控制面状态提供串行、原子 JSON 文件读写。 */
export class JsonFileRepository<T> {
  // Agent 和 Workflow 可持有同文件的不同仓库实例；写队列必须按文件共享。
  private static readonly writes = new Map<string, Promise<void>>();
  private value: T | null = null;
  private pending: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string,
    private readonly initialValue: () => T,
    private readonly persistenceEnabled = true,
  ) {}

  async read(): Promise<T> {
    if (!this.persistenceEnabled) {
      this.value ??= this.initialValue();
      return structuredClone(this.value);
    }
    // 持久化状态每次读取最新文件，避免另一实例写入后仍使用过期缓存。
    const raw = await readFile(this.filePath, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    return raw === null ? this.initialValue() : JSON.parse(raw) as T;
  }

  async update(mutator: (value: T) => void): Promise<T> {
    let result: T | null = null;
    const key = path.resolve(this.filePath);
    const previous = this.persistenceEnabled ? JsonFileRepository.writes.get(key) : this.pending;
    const operation = (previous ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const current = await this.read();
      mutator(current);
      if (this.persistenceEnabled) await this.write(current);
      if (!this.persistenceEnabled) this.value = structuredClone(current);
      result = structuredClone(current);
    });
    this.pending = operation;
    if (this.persistenceEnabled) JsonFileRepository.writes.set(key, operation);
    try { await operation; }
    finally {
      if (JsonFileRepository.writes.get(key) === operation) JsonFileRepository.writes.delete(key);
    }
    return result as T;
  }

  private async write(value: T): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
      // 同目录 rename 原子替换，不能先删除目标，否则崩溃会留下空档。
      await rename(temp, this.filePath);
    } finally { await rm(temp, { force: true }); }
  }
}
