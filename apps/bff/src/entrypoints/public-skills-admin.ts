import { readFileSync, statSync } from "node:fs";
import { resolveSopDataRoot } from "../config.js";
import { SopDatabase } from "../storage/sop-database.js";
import { OrganizationSkillsRepository } from "../skills/organization-skills.repository.js";

// 离线平台维护入口：显式指定包文件，不读取用户会话或服务管理 Token。
const file = process.argv[2];
if (!file || process.argv.length !== 3 || statSync(file).size > 65_536) throw new Error("Usage: pnpm --filter agent-bff skills:public:import <text-package.json> (max 64 KiB)");
const input: unknown = JSON.parse(readFileSync(file, "utf8"));
const database = new SopDatabase({ sopDataRoot: resolveSopDataRoot() });
try {
  const published = new OrganizationSkillsRepository(database).importPublic(input);
  process.stdout.write(`${JSON.stringify(published)}\n`);
} finally { database.onModuleDestroy(); }
