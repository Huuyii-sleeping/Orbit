# Orbit 产品 CLI

`orbit` 调用 Web 工作台共用的 BFF 产品 API。Agent 配置、聊天会话、SOP 草稿和运行记录都保存在目标工作台。需要 Node.js 22+ 和正在运行的 Orbit BFF。当前适用于本地或单用户部署。共享 SaaS 模式的浏览器登录和工作区权限由 BFF 管理，当前未提供产品 CLI 登录流程。

## 使用

在仓库根目录运行 `pnpm --silent orbit --help`。独立安装时，先打包，再通过 pnpm 安装命令。

```bash
pnpm --dir apps/orbit-cli pack --pack-destination /tmp
pnpm add -g /tmp/orbit-cli-0.1.0.tgz
orbit --help
```

默认连接 `http://127.0.0.1:3182`。用 `ORBIT_URL` 或在子命令后用 `--url` 指定其他产品地址。

| 命令 | 操作 |
| --- | --- |
| `orbit status` | 检查 BFF 与 Agent 服务 |
| `orbit agent list\|create\|update\|publish\|versions` | 管理 Agent 草稿和发布版本 |
| `orbit session list\|new\|show\|send` | 开启和查看会话，向默认助手或绑定的 Agent 发送消息 |
| `orbit sop list\|show\|import\|export\|update\|publish\|versions\|run` | 管理 SOP，并按草稿或发布版本执行 |
| `orbit run list\|show\|resume\|cancel` | 查询运行、处理审批和取消 |
| `orbit skill list`、`orbit model list` | 查看技能和模型连接 |

```bash
orbit agent create --file agent.json
orbit session new --agent <agent-id>
orbit session send <session-id> "总结这次讨论"
orbit sop export <sop-id> > sop.json
orbit sop update <sop-id> --revision 0 --file sop.json
orbit sop publish <sop-id> --revision 1
orbit sop run <sop-id> --draft
orbit sop run <sop-id> --version <version-id> --file inputs.json
orbit run show <run-id>
orbit run resume <run-id> <interrupt-id> approve --key <本次决定的幂等键>
```

执行 `orbit <子命令> --help` 查看参数。所有 `--file` 都接受 `-`，用于从标准输入读取 JSON 对象。成功结果以 JSON 输出到 stdout，SOP 导出直接输出定义以便重新导入。错误写入 stderr，参数或文件错误退出码为 2，请求错误退出码为 1。重试同一次审批决定时使用同一个幂等键。
