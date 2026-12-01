import { createHash } from "node:crypto";
import { SkillValidatorService } from "./skill-validator.service.js";
import type { OrganizationTextSkillPackage } from "@orbit/runtime-contracts";

/** 安全错误只暴露固定描述，不回显上传正文或服务器路径。 */
export class OrganizationSkillError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message = "组织技能操作失败。") { super(message); }
}

/** 严格文本包：不解压、不写工作目录，不采信文件类型/权限声明；总量也受限。 */
export function validateOrganizationSkillPackage(value: unknown) {
  const invalid = () => { throw new OrganizationSkillError(400, "SKILL_PACKAGE_INVALID", "只允许路径规范、大小受限且无权限声明的说明型文本包。"); };
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => key !== "files")) return invalid();
  const raw = (value as { files?: unknown }).files;
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 32) return invalid();
  const files: OrganizationTextSkillPackage["files"] = []; const paths = new Set<string>(); let bytes = 0;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || Object.keys(entry).some((key) => key !== "path" && key !== "content")) return invalid();
    const { path, content } = entry;
    // 仅 ASCII 规范相对路径，禁止路径别名、隐藏文件、Windows 路径以及 Unicode/大小写碰撞。
    if (typeof path !== "string" || path.length > 160 || !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(?:md|txt|json)$/.test(path)
      || path.startsWith("scripts/") || paths.has(path.toLowerCase()) || typeof content !== "string"
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(content)
      || Buffer.from(content).toString("utf8") !== content || Buffer.byteLength(content) > 8192) return invalid();
    paths.add(path.toLowerCase()); bytes += Buffer.byteLength(path) + Buffer.byteLength(content);
    if (bytes > 16_384) return invalid();
    files.push({ path, content });
  }
  for (const path of paths) {
    const parts = path.split("/");
    while (parts.length > 1) { parts.pop(); if (paths.has(parts.join("/"))) return invalid(); }
  }
  const validated = new SkillValidatorService().validatePackage({ files });
  if (!validated.ok) return invalid();
  // 未知元数据不能夹带本轮尚未开放的工具、钩子、URL 或执行配置。
  const metadata = JSON.parse(files.find((file) => file.path === "skill.json")!.content) as Record<string, unknown>;
  if (!metadata || Array.isArray(metadata) || Object.keys(metadata).some((key) => !["id", "name", "version", "permissions", "summary", "description", "tags"].includes(key))
    || metadata.permissions !== undefined && (!Array.isArray(metadata.permissions) || metadata.permissions.length)
    || metadata.id !== validated.package.manifest.id || metadata.version !== validated.package.manifest.version) return invalid();
  const permissions = files.find((file) => file.path === "permissions.json");
  if (permissions) {
    let data: unknown; try { data = JSON.parse(permissions.content); } catch { return invalid(); }
    if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => key !== "permissions")
      || !Array.isArray((data as { permissions?: unknown }).permissions) || (data as { permissions: unknown[] }).permissions.length) return invalid();
  }
  const canonical = JSON.stringify({ files: files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0) });
  if (Buffer.byteLength(canonical) > 65_536) return invalid();
  return { package: JSON.parse(canonical) as OrganizationTextSkillPackage, manifest: validated.package.manifest,
    canonical, bytes: Buffer.byteLength(canonical), hash: createHash("sha256").update(canonical).digest("hex") };
}
