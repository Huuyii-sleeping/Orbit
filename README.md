# Orbit

一体化 AI Agent 工作台：配置 Agent、管理技能、编排 SOP、测试运行和发布版本。

当前开发顺序、阶段状态与验收标准见 [开发路线](docs/development-roadmap.md)。

本地配置助手的后端会话、受控工具与设计记忆策略见 [Memory / Context 说明](docs/agent-builder-memory.md)；本次接口不向共享 SaaS 开放。

## 项目结构

| 目录 | 职责 |
| --- | --- |
| `apps/web-console` | React + Vite 界面：Agent、聊天、Skill Hub、SOP、设置 |
| `apps/orbit-cli` | 独立的 `orbit` 命令，使用产品 API 管理 Agent、会话和 SOP |
| `apps/bff` | NestJS 产品 API，管理配置与版本，代理运行请求 |
| `apps/agent-cli` | `agent-runtime` 服务包，提供 Agent HTTP、Mastra Runtime 和 MCP 服务 |
| `apps/skill-registry` | 独立技能仓库，管理技能包、版本和下载 |
| `packages/workflow-core` | 工作流模型、节点注册、校验和编译 |
| `packages/runtime-contracts` | Agent、Workflow、Tool、Memory 运行接口 |
| `packages/service-auth` | BFF 与 Agent 服务之间的受信令牌、租户上下文和同源地址校验 |
| `skills` / `registries` | 产品内置技能与仓库种子数据 |
| `examples/python` / `examples/typescript` | 独立教学示例，不参与生产构建 |
| `docs/architecture.md` | 当前目录职责与依赖边界 |

调用链：

```text
Web / Orbit CLI → BFF → Agent Service → Runtime Ports → Mastra → 模型 / 工具 / Memory
```

Web 和 Orbit CLI 都访问 BFF 的 `/api/*`。产品层使用共享契约，Mastra 的内部类型和执行状态留在运行时适配层。生产运行时锁定为 `@mastra/core@1.52.1`。

对外 SaaS 的认证、租户隔离现状和部署要求见 [SaaS 身份说明](docs/saas-identity.md)。默认仅开放身份和个人配置接口；SaaS `/studio` 已支持登录、组织选择和受限审批工作流，预发布联调可显式启用 [受限 Workflow 入口](docs/workflow-authenticated-entrypoint.md)，生产 IdP 与部署验收仍待完成。

M2 已接通组织模型管理、固定引用、OpenBao 独立凭据、无工具 LLM 执行、SSRF 出口和调用额度，详见 [组织模型连接说明](docs/organization-model-connections.md)。两端模型开关默认关闭，目标部署验收后再显式启用。

M3 的私有/显式组织共享聊天、历史、摘要、SSE 和删除保留期见 [组织会话与 Memory](docs/organization-sessions-and-memory.md)。服务端提供独立 API，两端聊天开关默认关闭，不扩大本机工作台入口。

M4 本轮限定组织说明型技能：安全上传、独立公共/私有目录、固定发布与聊天绑定，并支持组织版本停用/恢复、撤回和未引用正文回收；SaaS 管理页提供预览、版本比较、Agent 固定绑定与私有验证聊天，公共版本通过部署 CLI 治理并记录系统操作者审计；通用文件、代码和网络执行继续关闭，详见 [说明型技能](docs/organization-instruction-skills.md)。

服务端后续开发按 [Server 开发路线与进度](docs/server-development-roadmap.md) 推进，文档包含当前状态、阶段任务、验收条件和代码入口，可在侧边栏打开并随开发更新。

服务端按进程内模块组织，现有部署和端口保持不变：

| BFF 模块目录 | 职责与依赖 |
| --- | --- |
| `workspace/` | 个人资料和界面设置，只依赖本地存储 |
| `sessions/` | 会话、聊天和消息流，只依赖 Runtime 连接 |
| `runtime-connection/` | 共享上游连接、健康检查、审计、安全和事件代理 |
| `skills/` | 技能目录、安装和校验，对 Agent 导出目录服务 |
| `agents/` | Agent 配置、版本和试跑，复用技能与工作流运行服务 |
| `sops/`、`workflow-runs/` | SOP 定义与运行控制，共享产品 SQLite |

`AppModule` 只组装模块和共享资源；领域模块显式声明依赖，不使用全局业务 provider。Agent 服务的 `services/chat-service.ts` 负责聊天会话和执行生命周期，`service-api/index.ts` 保留宿主门面，`mastra/` 负责模型与执行框架适配。供应商协议转换集中在 `mastra/models/`，Agent、SOP 和子 Agent 共用模型解析。

依赖创建统一放在装配边界：

- BFF 的 `storage/` 创建本地存储和产品数据库；Agent 版本仓库单独提供，SOP 与运行控制复用仓库契约，不重新注册 SQLite 实现。
- Agent 的 `bootstrap/app-runtime.ts` 组装配置与基础服务，`bootstrap/mastra-service.ts` 连接 Mastra 和运行端口；启动配置不携带 OpenAI 客户端。
- `AgentHost` 只接收会话存储；HTTP 领域模块显式导入运行依赖，按聊天、工具、技能、会话和事件注入所需能力。
- 会话与远程客户端复用 `runtime-contracts` 的消息类型；SDK 协议类型留在需要它们的适配或工具代码中。

## 启动

需要 Node.js 22+、pnpm 10.18.3，以及可访问的模型服务。

```bash
pnpm install --frozen-lockfile
```

可在启动后的「设置 → 模型配置」配置模型，并在 Agent 中选择。也可在 `apps/agent-cli/.env` 配置系统默认模型：

```dotenv
MODEL_ID=your-model-id
OPENAI_API_KEY=your-api-key
OPENAI_BASE_URL=https://your-model-endpoint/v1
```

分别在四个终端运行：

```bash
pnpm dev:skill-registry
pnpm dev:runtime
pnpm dev:bff
pnpm dev:web
```

| 服务 | 默认地址 |
| --- | --- |
| Web | http://127.0.0.1:5173 |
| BFF | http://127.0.0.1:3182 |
| Agent Service | http://127.0.0.1:3181 |
| Skill Registry | http://127.0.0.1:3190 |

技能仓库也可用 `pnpm docker:skill-registry` 启动。

### Orbit 产品 CLI

在仓库根目录运行 `pnpm dev` 打开命令帮助。连接到正在运行的 BFF 后，可以在终端操作 Web 工作台里的 Agent、会话和 SOP。

```bash
pnpm --silent orbit status
pnpm --silent orbit agent list
pnpm --silent orbit session new --agent <agent-id>
pnpm --silent orbit session send <session-id> "总结这次讨论"
pnpm --silent orbit sop list
pnpm --silent orbit sop run <sop-id> --version <version-id> --file inputs.json
pnpm --silent orbit run show <run-id>
```

默认连接 `http://127.0.0.1:3182`，可通过 `ORBIT_URL` 或子命令的 `--url` 指定地址。当前支持本地或单用户部署。独立安装、可用命令和脚本输出约定见 [Orbit CLI](apps/orbit-cli/README.md)。

## 配置与数据

| 环境变量 | 默认值 / 用途 |
| --- | --- |
| `AGENT_HTTP_PORT` | `3181` |
| `AGENT_HTTP_HOST` | 默认 `127.0.0.1`；对外监听必须配置服务令牌 |
| `AGENT_SERVICE_TOKEN` | BFF 与 Agent 服务共用的内部 Bearer 令牌；生产必填，不传给浏览器 |
| `AGENT_MODE` | 开发默认 `local`，生产强制 `saas`；SaaS 请求需携带 BFF 生成的可信租户身份 |
| `BFF_PORT` | `3182` |
| `AGENT_SERVICE_BASE_URL` | `http://127.0.0.1:3181` |
| `SKILL_REGISTRY_PORT` | `3190` |
| `SKILL_REGISTRY_SERVICE_URL` | `http://127.0.0.1:3190` |
| `SKILL_REGISTRY_ADMIN_TOKEN` | Registry 管理凭据；生产部署必须覆盖本地开发默认值 |
| `VITE_BFF_URL` | Vite `/api` 代理目标，默认 `http://127.0.0.1:3182` |
| `SKILLHUB_DATA_ROOT` | BFF 技能目录，默认 `<cwd>/.data/skills` |
| `SOP_DATA_ROOT` | 产品 SQLite 目录，默认 `<cwd>/.data/sops` |
| `BFF_MODE` | 开发默认 `local`，生产强制 `saas`；OIDC 参数见 SaaS 身份说明 |
| `SKILL_REGISTRY_DATA_ROOT` | Registry 数据目录，默认 `<cwd>/runtime/skill-registry` |

Mastra 的 Memory 和 snapshot 使用 LibSQL，数据位于 `<cwd>/.runtime/mastra/v1/`。BFF 产品配置与 Runtime 执行状态分开存储；Skill Hub 安装目录必须与 Agent 读取目录一致。路径以服务进程工作目录为基准，切换启动方式时应显式配置共享目录。

模型、安全、保留期和隐私选项见 `apps/agent-cli/src/config/runtime-config.ts`。运行数据、`.env` 和凭据不提交到 Git。

## 多模型接入

本节描述本地工作台与 CLI 配置；共享 SaaS 使用上文的组织连接、OpenBao 和独立执行策略，不读取本机连接或环境模型 Key。

Agent 详情分为「配置」「试跑」「版本」三个页签；切换页签保留未保存的草稿和测试输入。配置按基本信息、职责、模型、能力和高级配置分区，场景、颜色和标签收在展示设置中。

工作台可在「设置 → 模型配置」或 Agent 的「添加模型」弹窗中选择接入方式，填写模型 ID、API 地址和 API Key。供应商目录来自当前 Mastra 版本的内置注册表，支持按名称或 ID 搜索，包括 OpenAI、Anthropic、Google、DeepSeek 等；列表最后保留「其他服务 · OpenAI 兼容」。新建时需主动选择接入方式，不默认强制使用兼容接口。原生供应商优先使用框架默认地址，也可覆盖；通用兼容服务和需要账户专属地址的供应商必须填写完整 API 地址。依赖未装配 Gateway 的条目会标记为暂不可用，目录加载失败时可重试，不使用静态列表替代。已有连接不自动切换接入方式，连接名称留空时使用模型 ID。保存后立即可供 Agent 选择，无需重启；保存连接本身不会调用模型。可在设置中编辑模型、地址与密钥；密钥留空保留原值，也可显式清除。编辑生成新修订，在 Agent 中切换至最新配置后保存并试跑；既有发布版本仍引用原修订。模型配置支持删除和恢复：删除仅将其从可选目录移除，保留凭据及已有 Agent、发布版本的引用；在「已删除配置」中恢复后可重新选择。

密钥使用本机密钥文件加密保存于 Agent 服务工作目录的 `.runtime/model-connections/`，目录不纳入 Git；备份或迁移时需要同时保留连接文件和密钥文件。公开目录、Agent 草稿和版本仅包含连接引用，不包含 API Key。本机加密不能防止拥有该目录读取权限的用户解密。

新建 Agent 的名称和职责必填，其余说明可以留空。可用能力默认不授权，内部管理工具收在高级工具中；输出默认使用内置文本契约，自定义 JSON Schema 在高级输出配置中编辑。操作标签只作展示，不执行工具或 SOP。

独立试跑和 SOP Agent 节点使用对应草稿或固定版本的职责、输出约束及绑定技能。未提供显式 system 指令的宿主对话继续使用默认提示词。

Agent「配置 → 高级配置 → 高级输出配置」可选择输出约束方式。默认兼容模式保持提示词约束与事后校验；「Mastra 结构化输出」将相同 Schema 交给框架，按供应商协议使用 JSON Schema、JSON 模式或受约束工具调用，最终仍校验结果。该设置随 AgentVersion 固定，修改草稿不会影响既有 SOP。上游拒绝格式、缺失结构化结果或校验失败时明确报错，不补发提示词降级请求；节点本身已配置的失败重试仍按原策略执行。普通 CLI 和没有显式请求结构化输出的对话保持现有行为。

模型接入直接使用 Mastra 内置 `ModelsDevGateway` 和供应商注册表。Orbit 仅处理连接配置、模型别名与产品能力约束，不维护供应商 SDK 工厂或协议 Adapter。普通 Agent、SOP LLM 节点和子 Agent 使用同一个解析入口。

标准供应商可直接填写 Mastra 的模型引用，如 `openai/gpt-4.1`、`anthropic/claude-sonnet-4-5`、`google/gemini-2.5-flash`、`deepseek/deepseek-chat`。供应商、地址及默认密钥环境变量由当前 Mastra 版本的注册表提供，实际模型可用性由供应商账户决定。

旧部署的裸模型 ID（如 `qwen-plus`）继续读取 `OPENAI_API_KEY` 和 `OPENAI_BASE_URL`（兼容 `OPENAI_BASEURL`），仅作为默认 Chat 兼容连接。配置多连接或自定义地址时，参考 [models.example.json](apps/agent-cli/models.example.json)：

```dotenv
MODEL_CONFIG_FILE=/absolute/path/to/models.local.json
MODEL_PROVIDER=qwen
MODEL_ID=writer
DASHSCOPE_API_KEY=your-key
ANTHROPIC_API_KEY=your-other-key
```

配置文件的 `providers` 定义连接：`provider` 填 Mastra 供应商 ID，`baseUrl` 和 `apiKeyEnv` 可覆盖其默认连接。通用 Chat 兼容端点填写 `provider: "openai-compatible"` 并提供 `baseUrl`；省略 `apiKeyEnv` 可连接无认证本地服务。原生协议自定义地址同样由 Mastra Gateway 解析，不通过会强制变为 Chat 协议的模型对象 `url` 字段接入。

`models` 定义模型别名及 `supportsTools`、`supportsTemperature` 约束；`providerOptions` 按框架原样下发，具体可用字段以 Mastra 内置 SDK 为准。OpenAI 的 Chat Completions 和 Responses 接口选择由供应商注册信息决定，不作为两个项目 Adapter 暴露。旧版试验配置中的 `protocol`、`includeUsage` 已移除，请改为示例中的供应商配置。修改配置后重启 Agent 服务。

流式用量统计由框架与上游共同决定：通用兼容 Gateway 不主动请求 `stream_options`，部分服务可能不返回 token 用量。未返回的用量不表示零消耗。协议接入也不保证模型支持工具或原生 JSON Schema；Agent 可显式选择 Mastra 结构化输出，工作流仍在输出后校验发布版本 schema，不自动修复格式。显式 Agent 模型与全局 `MODEL_CODING` 策略冲突时会报错。

```bash
# 无云端调用：Mastra 原生供应商工厂对接本地协议端点
pnpm --filter agent-runtime test:models
# 显式云端调用，会消耗供应商额度；使用内存测试数据
pnpm --filter agent-runtime test:models:live writer reviewer
```

MCP 客户端与服务端统一使用 `@mastra/mcp`，握手、工具 schema 转换和标准 stdio 传输交给框架。Orbit 保留信任名单、工具白名单、并发限制、鉴权状态、审批与脱敏。MCP 操作统一使用连接的 `requestTimeoutMs`，不再执行旧客户端独立的 `startupTimeoutMs` 计时逻辑。stdio 使用标准逐行 JSON，已移除历史 Content-Length 私有帧；业务错误通过标准 MCP `isError` 返回。

## 产品边界

- Agent 草稿可编辑，发布版本不可变；生产 SOP 和 Agent 节点绑定固定版本。
- Workflow 用于构成 Agent 能力；Human Approval 是单次 run 的暂停与恢复，不建立全局审批系统。
- Mastra snapshot 是执行状态的权威来源；BFF 仅保存必要的运行投影。
- 当前开放条件分支、collect 模式 Parallel/Merge、Iteration、Loop、Subworkflow、Agent、Human Approval 和审批暂停点的重启恢复。人工审批选择「本地人工确认」，在当前 run 中批准或拒绝；组织角色和多人审批未开放。运行目录由单个 Agent 服务进程持有，不支持多个进程共同写入。活动模型请求崩溃后的自动续跑不在当前完成承诺中。
- 并行节点默认等待全部分支并收集结果，最大并发受配置及平台上限 10 约束。聚合结果包含各分支的 `status` 与 `output/error`；部分分支失败后流程仍可继续，由下游条件决定补偿或汇总。按声明顺序聚合返回数组，按分支 ID 聚合返回对象。
- `parallelFailFast` 独立关闭：当前 Mastra 版本无法满足活动 sibling 的 fail-fast 取消语义。旧草稿若使用该策略，需要明确改成 collect 后再发布或试跑；父流程主动取消仍会取消活动分支。
- 条件节点可配置变量引用，默认由主表达式选择是/否；多路规则按顺序首次命中，末条可用 `true` 兜底，无命中明确失败。旧默认 true/false 形状修正为跟随主表达式，旧自定义分支保留规则语义。未选路径不会调用 Agent；汇合后需要统一数据时，可用变量节点接收实际活动路径的输入。
- Runtime 只有 Mastra，不能通过自建 fallback 引入第二套执行引擎。

主要 BFF API：`/api/agents`、`/api/agent-versions`、`/api/sessions`、`/api/skills`、`/api/sops`、`/api/workflow-runs`。运行控制支持查询、SSE 事件、取消和按 run 恢复。

## 开发与验证

直接阅读相关源码和测试，明确目标后实施小步修改；不要求生成 proposal、design、tasks 或归档流程。项目规则统一维护在 [AGENTS.md](AGENTS.md)。仓库不保留历史 PRD 和 OpenSpec 流程文件。当前目录与依赖边界见 [架构说明](docs/architecture.md)。

```bash
pnpm build
pnpm test
pnpm check:workflow-boundaries
pnpm check:structure
```

修改单个功能时先运行相关包测试，例如 `pnpm --filter agent-web-console test`。Agent 发布检查见 [RELEASE_CHECKLIST.md](apps/agent-cli/RELEASE_CHECKLIST.md)。

完成后汇报改动和验证结果，用户验收后才提交；不自动 push。
