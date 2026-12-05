#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createApiClient } from "./api.js";
import { commands } from "./commands.js";
import { UsageError } from "./input.js";

const globalOptions = { help: { type: "boolean", short: "h" }, url: { type: "string" } };
const defaultUrl = "http://127.0.0.1:3182";

function printHelp(entries) {
  const lines = entries.map(([name, { args = [], usage, summary }]) => {
    const command = ["orbit", name, ...args.map((arg) => `<${arg}>`), usage].filter(Boolean).join(" ");
    return `  ${command}\n    ${summary}`;
  });
  console.log([
    "Orbit 产品 CLI",
    "",
    ...lines,
    "",
    `用 ORBIT_URL 或在子命令后用 --url <url> 指定产品地址，默认 ${defaultUrl}。`,
    "用 --help 查看帮助。成功结果以 JSON 写入 stdout。",
  ].join("\n"));
}

async function main(args) {
  const entries = Object.entries(commands);
  if (args.length === 0 || (args.length === 1 && ["-h", "--help"].includes(args[0]))) {
    printHelp(entries);
    return;
  }

  const [group, action] = args;
  const name = group === "status" ? group : `${group} ${action}`;
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) {
    const matches = entries.filter(([key]) => key.startsWith(`${group} `));
    if (matches.length && (!action || action === "--help" || action === "-h")) {
      if (args.length > 2) throw new UsageError("请用 orbit --help 查看用法。");
      printHelp(matches);
      return;
    }
    throw new UsageError("未知命令。请用 orbit --help 查看用法。");
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: args.slice(group === "status" ? 1 : 2),
      options: { ...globalOptions, ...command.options },
      allowPositionals: true,
    });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const { values, positionals } = parsed;
  if (values.help) {
    printHelp([[name, command]]);
    return;
  }
  if (positionals.length !== (command.args?.length ?? 0) || positionals.some((value) => !value.trim())) {
    throw new UsageError(`参数不匹配。请用 orbit ${name} --help 查看用法。`);
  }

  // 参数和文件验证在实际请求前完成，帮助和本地输入错误无需连接服务。
  const api = (...request) => createApiClient(values.url ?? process.env.ORBIT_URL ?? defaultUrl)(...request);
  const result = await command.run(api, positionals, values);
  console.log(JSON.stringify(result, null, 2));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = error instanceof UsageError ? 2 : 1;
}
