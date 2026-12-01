# M4：组织说明型技能

更新：2026-11-30。本轮只实现说明型技能管理和无工具聊天中的使用；文件工具、脚本、容器、网络工具和 MCP 不在本轮范围。完整 M4 仍未完成。

## 能力边界

说明型技能是 `SKILL.md` 与参考文本的固定集合，提供组织业务说明、写作规则或参考资料。系统把获准版本的文本加入聊天上下文，不执行其中的脚本、命令、URL、钩子或工具声明，不自动下载文档中的链接。文档中的自然语言不是服务端授权。

独立目录与旧本机 Skill Hub 分开。本轮包内容保存在产品 SQLite 中，不解压、不安装到工作区，也不继承内置、本机上传或远程 Registry 的全局安装状态。调用模型仍使用 M2 的 OpenBao、出口校验、输入/输出预算和用量机制。

## 组织、公共目录与权限

私有版本按可信 `issuer + tenantId` 查询，属于整个组织，同组织有 `skill.read` 的成员可以查看草稿和已发布包。公共版本位于平台独立命名空间，所有有读取权限的组织都能查看已发布内容。两者同名、同语义版本互不覆盖，引用分别为 `org-skill:<uuid>` 和 `public-skill:<uuid>`。

| 操作 | 权限 / 角色 |
| --- | --- |
| 列表、详情、包下载 | `skill.read`：viewer、editor、publisher、operator、approver、admin |
| 上传组织新版本 | `skill.edit`：editor、operator、admin |
| 发布组织版本 | `skill.publish`：publisher、admin |
| Agent 绑定、发布与创建/发送技能聊天 | `skill.use`：editor、operator、publisher、admin；仍需对应 Agent、Session 和模型权限 |
| 公共包导入 | 仅平台维护 CLI；任何租户管理员都不能通过 HTTP 写公共目录 |

角色来自现有 OIDC 签名组织声明。service Bearer 不代替用户的编辑、发布或使用权限。内部 Agent 会话回调只解析当前组织已固定的版本；它没有上传、发布或安装能力。

组织上传和发布记录可信 actor、资源和结果审计，业务写入与成功审计同事务。上传资源以 `skillId@version` 标识，发布使用固定引用；审计不包含技能正文。平台公共导入保留 `createdBy=platform` 与创建/发布时间，并向维护终端输出引用和哈希；此入口没有新增平台操作者审计系统。

## 上传格式与校验

只接受 JSON 文本包：

```json
{
  "files": [
    { "path": "SKILL.md", "content": "---\nname: writing-guide\ndescription: Writing guide\n---\n用简洁文字解释用户提供的资料。" },
    { "path": "skill.json", "content": "{\"id\":\"writing-guide\",\"name\":\"Writing guide\",\"version\":\"1.0.0\",\"permissions\":[]}" },
    { "path": "references/notes.txt", "content": "术语和业务参考资料。" }
  ]
}
```

- 必须包含 `SKILL.md`、`skill.json`，沿用现有技能的身份和规范语义版本校验。
- 包及文件对象严格校验字段，拒绝伪造 scope、actor、链接类型、执行配置等。
- 仅允许 ASCII 规范相对路径，扩展名 `.md`、`.txt`、`.json`；拒绝绝对路径、点路径、反斜杠、隐藏文件、大小写冲突、重复路径、文件/目录冲突和 `scripts/`。
- 每包最多 32 文件；单文件最多 8 KiB；路径与正文合计最多 16 KiB；规范 JSON 最多 64 KiB。拒绝控制字符和非法 UTF-8 表示，不接受压缩包或二进制附件。
- `skill.json` 只允许 id/name/version/permissions/summary/description/tags，permissions 必须缺省或为空；可选 `permissions.json` 也只能声明空权限。

JSON 文本没有可恢复的文件链接、模式或可执行位，因此没有符号链接创建和解压膨胀路径。本轮无需沙箱；未来接入可执行文件、解压包或工具时必须重新设计执行边界，不能沿用“文本已校验”作为执行许可。

## 固定发布与实际使用

上传生成未发布版本；同组织相同 `skillId + version` 的相同规范内容重试返回原引用，内容不同返回 409。文件按路径排序后生成 SHA-256，数据库触发器禁止修改正文、哈希、归属和已写入的发布时间。发布只将版本从未发布变为已发布，重复相同请求安全。

Agent 创建/更新接受 `skillReferences` 字符串数组，最多 4 个、不允许重复；用户不提交哈希、来源、版本或文件路径。服务端解析已发布版本，将引用、语义版本、内容哈希和来源写入草稿及不可变 AgentVersion。发布使用 revision 并在异步 hash 后复查配置与技能；跨组织、未发布、本机 ID 和伪造绑定拒绝。

聊天创建和内部授权回调重新校验固定绑定。`SKILL.md` 与参考文本进入模型输入，`skill.json`、`permissions.json` 不进入技能说明。技能合并上下文最多 3,500 UTF-8 字节，超出时明确拒绝，不静默截断；它和 Agent 指令、历史、当前消息共同受 M2 的 6,000 字节输入上限约束。因此能安全保存的参考包，不一定能整体绑定进当前小上下文聊天，须先精简。Agent 保存、发布、新建会话与旧会话执行回调还会检查固定指令加技能的合计 UTF-8 字节数，为换行与至少一个字节的非空消息留出空间；超过时返回 413 AGENT_CONTEXT_LIMIT。此检查防止固定配置本身耗尽输入预算，不保证任意大小的实际消息或历史都能放入。

发布 `2.0.0` 不改变 `1.0.0` 的引用；更新 Agent 草稿也不改变旧 AgentVersion 和已创建会话。所有聊天仍为无工具模型请求，技能不授予任何文件、Bash、网络或 MCP 能力。

## API、额度与部署

| 接口 | 用途 |
| --- | --- |
| `GET /api/organization-skills?scope=organization` | 组织版本分页，默认 50、最多 100，nextCursor 翻页 |
| `GET /api/organization-skills?scope=public` | 已发布公共版本分页 |
| `POST /api/organization-skills` | 上传说明型包 |
| `GET /api/organization-skills/:reference` | 版本摘要 |
| `GET /api/organization-skills/:reference/package` | 下载包 JSON，经鉴权响应并禁止缓存 |
| `POST /api/organization-skills/:reference/publish` | 提交 `{ "packageSha256": "..." }` 发布 |

每组织最多 1,000 个不可变版本、8 MiB 规范包正文，公共目录也使用同一目录上限；上传与发布受既有分类 HTTP 限流。当前不提供删除、停用、撤回和版本空间回收；这些生命周期操作需要另行确定已有 AgentVersion 的处置策略，不通过覆盖或自动清除旧版本腾出空间。

新增 `BFF_SAAS_SKILL_ACCESS=disabled|restricted`，默认 disabled，启用要求聊天、模型和 Workflow 均为 restricted。Agent 继续使用 M3 聊天开关；没有新增可执行技能开关。关闭技能开关后，已有绑定技能的会话也不能继续解析执行配置；不带技能的 M3 聊天保留原行为。

公共包由具备部署文件系统权限的维护者导入，先在隔离环境验证，再按维护流程执行；命令不会把任意 Registry 内容自动同步成平台公共包：

```bash
# 在 apps/bff 的工作目录配置 SOP_DATA_ROOT，指向目标产品库目录。
SOP_DATA_ROOT=/absolute/path/to/sops pnpm --filter agent-bff skills:public:import /absolute/path/to/text-package.json
```

维护者应保存命令输出的引用/哈希。此命令不接受用户 Cookie、角色或服务 Token；租户 HTTP 无公共写入路径。

## 验证

```bash
pnpm build
pnpm --workspace-concurrency=1 -r test --maxWorkers=2 --minWorkers=1
pnpm test:skills:saas
pnpm check:structure
pnpm check:workflow-boundaries
git diff --check
```

`test:skills:saas` 复用独立 Keycloak、OpenBao、HTTPS、BFF、独立 Agent 和真实 Mastra SDK；模型供应商为隔离协议 fixture，不消耗收费模型额度。检查权限、私有/公共读取、恶意上传、固定版本、实际模型输入含正确技能且不包含新版本、没有 tools、摘要及进程重启后绑定不漂移，随后清理会话与测试环境。

2026-11-30 验收：全仓构建通过；1,114 项常规测试通过（另 6 项 live 按设计跳过）；`pnpm test:skills:saas` 的 4 项真实服务测试通过。公共 CLI 在隔离临时库导入/重试通过，引用与哈希一致，未产生解压文件；结构、依赖边界、UTF-8、文档链接与 diff 检查通过。

组合真实服务用例覆盖 M2/M3/M4，并触发既有执行限流后等待窗口恢复，未调高生产限制。公共/私有同名版本互不覆盖，跨组织绑定使用本组织合法模型以独立验证技能拒绝。没有新增管理页面，也未在本轮重跑历史浏览器用例；不把沙箱、文件工具、代码执行、完整 M4 或生产部署标记完成。既有 LibSQL checkpoint `SQLITE_BUSY` 警告另行保留。


## 本轮复验范围

按用户确认，M4 暂停在说明型技能与技能包内文本文件隔离，不继续实现沙箱或通用文件工具。文件隔离指可信组织范围的存储、下载、固定绑定与路径安全；不包含运行工作目录或宿主文件系统的隔离能力。

本轮补测复现了分页参数与发布哈希的隐式类型转换：数组 query 可能被错误接受、数组哈希可能返回冲突而非参数错误。已改为严格校验类型，畸形参数统一返回 400；原有组织归属检查仍独立执行。新增回归覆盖重复 query、数组哈希、大小写路径碰撞、编码路径、非法 Unicode，并验证技能文本只保存在 SQLite 中，数据库重启和平台备份恢复后哈希与组织归属不变。

本轮复验结果：`pnpm build` 通过；全仓 1,116 项常规测试通过（6 项 live 按设计跳过）；`pnpm test:skills:saas` 的 4 项真实服务测试通过，包括新增畸形 query 与发布哈希 HTTP 校验。结构/依赖边界、文档链接与 diff 检查通过，隔离测试容器与本轮临时数据已清理。未新增页面、沙箱或通用文件工具，也未执行提交。


## 组合输入预算修复

进一步排查复现：合法长度的中文 Agent 指令与合法大小的技能分别通过校验，但合计超过 M2 的 6,000 字节输入上限，配置仍可保存和发布，第一次调用才报 MODEL_INPUT_LIMIT。新增共享的 BFF 领域校验，复用 runtime-contracts 中的模型上限，分别接入保存、发布、创建会话及内部执行配置回调；旧版本也按同一规则拒绝，不重新发布或改写历史内容。新增回归先失败后修复，并检查拒绝保存/发布时没有新增配置或版本。实际模型输入、历史与当前消息的完整预算校验仍在 Agent 执行端保留。

本次修复验收：全仓构建、1,118 项常规测试（另 6 项 live 跳过）、4 项真实服务测试均通过。真实 HTTP 验证合计超额的中文指令与技能在 Agent 保存阶段返回 413 AGENT_CONTEXT_LIMIT；单测覆盖旧配置发布、旧版本创建会话及旧会话执行回调。结构、依赖边界、文档链接与 diff 检查通过。未改变既有数据，未提交；既有 LibSQL checkpoint 警告继续保留。


## 2026-12-01 提交前复验

Runtime 的快照限制安装改为复用 Mastra 的同一 LibSQL client，保留 WAL、5 秒忙等待和原有数据库资源配置，不再为初始化触发器另开 DDL 连接。先失败的关闭回归确认了正常创建/关闭/重开时原警告，修复后不再出现；Memory 重启读写和快照 INSERT/JSONB 更新限制继续通过。带额外数据库连接的压力测试仍可能触发 SQLITE_BUSY，这部分没有声明已解决。

真实服务验收曾在“Keycloak 注销调用到 SSE 关闭的总时长不超过 5 秒”处失败。Keycloak 按 sid 异步投递后通道通知，该总时长混合了 IdP 投递与本地撤销响应。测试改为先有界等待 BFF 的原会话接口返回 401，再要求活动 SSE 在 2 秒内由服务端关闭；仍明确拒绝客户端截止时间触发造成的假通过。生产撤销策略和订阅实现未放宽。

进一步诊断确认本轮 Keycloak 26.4.7 隔离 fixture 的同用户双会话批量注销只观察到一个 sid 通知，BFF 按规范只撤销收到通知的 sid，不扩大为 sub 全部撤销。fixture 改用 Keycloak 官方逐会话 DELETE API，逐一触发受验签的后通道通知；生产 IdP 的批量注销覆盖仍应在目标部署验收，不能由此宣称所有 Keycloak 批量注销已解决。

组合聊天验收包含生产限流真实窗口等待，测试用例时限调整为 240 秒、外层 runner 时限相应覆盖启动及清理。连续两轮在原注销失败点之后因测试/runner 时限中断，已记录而未算作通过；生产执行限流、模型超时、会话有效期与业务权限均未放宽。

最终复验通过：4 项真实服务测试成功，组合 M2/M3/M4 用例耗时 95.49 秒、Keycloak/API 用例 11.90 秒；同用户多个 sid 均由官方逐会话注销流程覆盖，服务端撤销后 SSE 按断言及时关闭。全仓构建、1,118 项常规测试、最终 Runtime 定向回归及结构/依赖检查通过。测试容器已清理。
