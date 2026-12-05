import { readFile } from "node:fs/promises";

/** 无效的 CLI 参数，对应退出码 2。 */
export class UsageError extends Error {}

/** 编码单个产品资源 ID，避免 URL 将点段解释成路径导航。 */
export function pathId(value) {
  if (!value?.trim() || value === "." || value === "..") throw new UsageError("请提供有效的资源 ID。");
  return encodeURIComponent(value);
}

/** 读取产品表单或运行输入的 JSON 对象，支持相对路径及标准输入。 */
export async function readJsonObject(file) {
  if (!file) throw new UsageError("请用 --file 指定 JSON 文件，或用 --file - 读取标准输入。");
  const label = file === "-" ? "标准输入" : file;
  let raw;
  try {
    if (file === "-") {
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      raw = Buffer.concat(chunks).toString("utf8");
    } else {
      raw = await readFile(file, "utf8");
    }
  } catch (error) {
    throw new UsageError(`无法读取 ${label}：${error.code ?? error.message}`);
  }

  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new UsageError(`${label} 包含无效的 JSON。`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new UsageError(`${label} 必须包含一个 JSON 对象。`);
  return value;
}

/** 校验乐观并发所需的草稿 revision。 */
export function revision(value) {
  const number = Number(value);
  if (!/^\d+$/.test(value ?? "") || !Number.isSafeInteger(number)) {
    throw new UsageError("请用 --revision 指定当前草稿的非负整数 revision。");
  }
  return number;
}
