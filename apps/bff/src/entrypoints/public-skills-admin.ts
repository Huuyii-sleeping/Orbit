import { readFileSync, statSync } from "node:fs";
import { resolveSopDataRoot } from "../config.js";
import { SopDatabase } from "../storage/sop-database.js";
import { PlatformSkillsService } from "../skills/platform-skills.service.js";
import type { OrganizationSkillTransition } from "@orbit/runtime-contracts";

const [command, argument, revision] = process.argv.slice(2);
const actions = ["disable", "restore", "withdraw", "reclaim"];
// 保留原来的 <file> 导入形式；actor 固定由系统身份取得，不能从参数自报。
const legacyImport = !!command && !["import", "get", "references", "list", "audit", ...actions].includes(command) && !argument;
const file = command === "import" ? argument : legacyImport ? command : undefined;
let input: unknown;
if (file) {
  if (process.argv.length !== (legacyImport ? 3 : 4) || !statSync(file).isFile() || statSync(file).size > 65_536) throw new Error("Public skill package must be a regular JSON file of at most 64 KiB");
  input = JSON.parse(readFileSync(file, "utf8"));
} else if (!((command === "get" || command === "references") && argument && !revision || command === "list" && !revision || command === "audit" && !argument
  || actions.includes(command) && argument && /^\d+$/.test(revision ?? "")) || process.argv.length > 5) {
  throw new Error("Usage: skills:public import <file> | list [cursor] | get/references <reference> | audit | disable/restore/withdraw/reclaim <reference> <expectedRevision>");
}
const database = new SopDatabase({ sopDataRoot: resolveSopDataRoot() });
try {
  const service = new PlatformSkillsService(database);
  const result = file ? service.importPackage(input) : command === "get" ? service.get(argument) : command === "references" ? service.references(argument) : command === "list" ? service.list(argument) : command === "audit" ? service.listAudit()
    : service.transition(argument, command as OrganizationSkillTransition, Number(revision));
  process.stdout.write(`${JSON.stringify(result)}\n`);
} finally { database.onModuleDestroy(); }
