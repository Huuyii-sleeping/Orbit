import type { OrganizationTextSkillPackage } from "@orbit/runtime-contracts";

/** 浏览器预检只限制输入形状与大小；完整安全校验由 BFF 独立执行。 */
export function parseSkillPreview(text: string): OrganizationTextSkillPackage {
  if (new TextEncoder().encode(text).byteLength > 65_536) throw new Error("技能包 JSON 不能超过 64 KiB。");
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error("请选择有效的技能包 JSON 文件。"); }
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => key !== "files")) throw new Error("技能包需要 files 数组。");
  const files = (value as { files?: unknown }).files;
  if (!Array.isArray(files) || files.length < 2 || files.length > 32 || files.some(file => !file || typeof file !== "object"
    || Object.keys(file).some(key => !["path", "content"].includes(key)) || typeof file.path !== "string" || typeof file.content !== "string")) throw new Error("每个文件必须包含 path 和 content，2 至 32 个文件。");
  return { files };
}

/** 比较固定版本的纯文本文件；不解析 HTML、执行脚本或加载外部链接。 */
export function compareSkillFiles(before: OrganizationTextSkillPackage, after: OrganizationTextSkillPackage) {
  const left = new Map(before.files.map(file => [file.path, file.content]));
  const right = new Map(after.files.map(file => [file.path, file.content]));
  return [...new Set([...left.keys(), ...right.keys()])].sort().flatMap(path => {
    const oldText = left.get(path), newText = right.get(path);
    return oldText === newText ? [] : [{ path, before: oldText, after: newText, kind: oldText === undefined ? "新增" : newText === undefined ? "删除" : "修改" }];
  });
}
