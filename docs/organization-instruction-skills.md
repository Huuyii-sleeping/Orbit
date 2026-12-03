# M4：组织说明型技能

更新：2026-12-01。M4 后续实现顺序见 [独立实现路线](m4-implementation-roadmap.md)。本轮只实现说明型技能管理和无工具聊天中的使用；文件工具、脚本、容器、网络工具和 MCP 不在本轮范围。完整 M4 仍未完成。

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

组织上传和发布记录可信 actor、资源和结果审计，业务写入与成功审计同事务。上传资源以 `skillId@version` 标识，发布使用固定引用；审计不包含技能正文。平台公共导入保留 `createdBy=platform` 与创建/发布时间，并向维护终端输出引用和哈希；v17 增加平台操作者审计，身份来自宿主系统用户，详见下文平台治理。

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

每组织最多 1,000 个未回收版本、8 MiB 规范包正文和 10,000 条版本身份（含回收墓碑），公共目录也使用同一目录上限；上传与发布受既有分类 HTTP 限流。组织版本现已支持停用、恢复、撤回和未引用正文回收，见下文生命周期规则；不提供删除版本身份或覆盖同名版本。

新增 `BFF_SAAS_SKILL_ACCESS=disabled|restricted`，默认 disabled，启用要求聊天、模型和 Workflow 均为 restricted。Agent 继续使用 M3 聊天开关；没有新增可执行技能开关。关闭技能开关后，已有绑定技能的会话也不能继续解析执行配置；不带技能的 M3 聊天保留原行为。

公共包由具备部署文件系统权限的维护者导入，先在隔离环境验证，再按维护流程执行；命令不会把任意 Registry 内容自动同步成平台公共包：

```bash
# 在 apps/bff 的工作目录配置 SOP_DATA_ROOT，指向目标产品库目录。
SOP_DATA_ROOT=/absolute/path/to/sops pnpm --filter agent-bff skills:public import /absolute/path/to/text-package.json
```

维护者应保存命令输出的引用/哈希。此命令不接受用户 Cookie、角色或服务 Token；租户 HTTP 无公共写入路径。

## SaaS 管理入口与平台治理（2026-12-01）

`/studio` 在服务端显式启用 `skillAccess=restricted` 时显示「技能管理」与「Agent 配置」。组织页面使用现有 OIDC Cookie 和预期组织请求头；切换组织、退出或身份失效时卸载页面、取消待返回请求并清除内存状态。没有在浏览器持久化技能正文、模型密钥或试跑消息。

技能页面支持公共/组织目录分页、JSON 文件上传预览、固定版本/哈希/状态、引用计数、文本文件比较和生命周期操作。预览使用 React 纯文本节点，不渲染包内 HTML，不自动访问 URL。版本比较从用户选中的同技能基准指向当前版本，显示新增/删除/修改文件及前后正文；对比候选来自当前已加载列表，可继续分页。前端只预检 JSON 形状和 64 KiB 上限，服务端完整执行路径、UTF-8、32 文件、8 KiB 单文件、16 KiB 合计、权限与配额检查。

上传者、发布者分别按现有角色显示按钮。发布固定 SHA-256，生命周期提交 expectedRevision；409 不自动重放，刷新真实状态后由用户核对。撤回与回收要求确认，带引用或引用尚未读取时禁用回收。公共版本在组织页面只读，即使组织 admin 也没有公共修改按钮或 HTTP 写入授权。

Agent 页面复用共享控制面契约，编辑名称、职责、组织模型连接和最多四个技能引用；保存后展示固定引用，发布历史独立展示版本与哈希。发布者只读取 Agent 草稿/版本，不请求其无权读取的模型目录。验证面板显式选择固定 AgentVersion，创建个人私有会话，发送消息消耗组织模型额度，失败重查沿用同一幂等键。支持取消运行与删除自己的验证会话；离开页面只中止浏览器查询，不自动取消服务器已受理的运行。这是管理验收入口，未扩展为完整聊天产品。

平台不新增自定义登录系统，也不将组织管理员升级成平台管理员。受控部署账号使用离线 CLI 打开目标产品库，边界是宿主文件和进程执行权限。建议部署使用可追溯的独立系统账号；共享 Unix 账号只能追溯到该系统账号，不能推断背后的人。

```bash
# 所有命令须设置 SOP_DATA_ROOT，明确指向目标产品库目录。
SOP_DATA_ROOT=/absolute/path/to/sops pnpm --filter agent-bff skills:public list
SOP_DATA_ROOT=/absolute/path/to/sops pnpm --filter agent-bff skills:public import /absolute/path/to/text-package.json
SOP_DATA_ROOT=/absolute/path/to/sops pnpm --filter agent-bff skills:public get 'public-skill:<uuid>'
SOP_DATA_ROOT=/absolute/path/to/sops pnpm --filter agent-bff skills:public references 'public-skill:<uuid>'
# 先 get 当前 revision，再操作；disable 可换为 restore / withdraw / reclaim。
SOP_DATA_ROOT=/absolute/path/to/sops pnpm --filter agent-bff skills:public disable 'public-skill:<uuid>' 0
SOP_DATA_ROOT=/absolute/path/to/sops pnpm --filter agent-bff skills:public audit
```

`list` 每页最多 100 条，返回 nextCursor 后可作为第二个参数翻页；`audit` 展示最近 50 条平台操作。旧 `skills:public:import <file>` 保持兼容并接入相同审计。包摘要的 createdBy 仍为平台标记，真实维护者记录在 `platform_skill_audit.actor=hostname:username:uid`，命令不接受自报 actor、组织 Cookie 或服务 Token。

导入与状态变更和平台审计在同一 SQLite 写事务提交；审计失败则回滚内容/状态。记录 action、reference、SHA-256、前后状态、revision 与时间，不记录正文或凭据。数据库触发器禁止应用更新/删除审计。具备宿主数据库完全写权限的恶意管理员仍能删除数据库或改 schema；这不是外部防篡改审计存储。

公共停用/撤回影响所有组织后续使用，仍保留历史可读语义。公共回收必须检查所有 issuer/组织的 Agent 草稿和历史版本；应用事务与 v17 数据库触发器同时拦截带引用回收。组织引用接口只返回当前组织的信息，跨组织引用只有离线平台维护者可查。平台服务不注册为组织 HTTP 接口，也拒绝租户请求上下文及租户作用域数据库调用。

v16 → v17 增加平台审计表并扩展公共引用回收触发器，保留原版本内容、哈希、状态和 revision。备份校验同步要求技能状态字段和平台审计表。首次升级部署仍须按已有运维流程备份产品库。

## 验证

以下保留各轮历史验收记录，管理入口本轮结果另见末尾，不用旧轮次的“未新增页面”描述判断当前实现。

```bash
pnpm build
pnpm --workspace-concurrency=1 -r test --maxWorkers=2 --minWorkers=1
pnpm test:skills:saas
# 先 pnpm build，再运行同一真实服务链路和 Chrome 页面验收。
ORBIT_BROWSER_EXECUTABLE='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' pnpm test:skills:browser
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


## 组织版本生命周期（2026-12-01）

产品库 v16 在固定版本上增加 `state` 与单调 `revision`。从主线 v15 或较早版本升级时，原有技能版本迁移为 active / revision 0，保留引用、正文、哈希和发布时间。旧 M4 预览库中的技能状态、修订和平台审计原样保留，升级时补齐主线 v15 的运行定义列。`published` 表示曾发布，`state=active` 才可用于新绑定与新执行，二者不能混用。

| 状态 / 操作 | 行为 |
| --- | --- |
| active → disable | 变为 disabled，可恢复；未发布草稿也可以停用 |
| disabled → restore | 恢复 active；未发布版本仍须单独发布 |
| active/disabled → withdraw | 变为 withdrawn，不能恢复或再次发布 |
| disabled/withdrawn → reclaim | 没有草稿和发布版本引用时才能回收正文，变为 reclaimed |
| reclaimed | 正文不可下载（410），身份和 SHA-256 继续保留，不能恢复或重新上传同名语义版本 |

新增接口：

- `POST /api/organization-skills/:reference/lifecycle/:action`，action 为 disable/restore/withdraw/reclaim，正文必须为 `{ "expectedRevision": 1 }`。
- `GET /api/organization-skills/:reference/references`，返回当前组织引用该版本的 Agent 草稿和固定版本；各类最多返回 100 条，并给出总数。

生命周期变更使用现有 `skill.publish` 权限（publisher/admin），引用查询使用 `skill.read`。未知 action/字段和非整数 revision 返回 400；旧 revision 返回 409。发布请求仍固定哈希，相同已发布内容的重试不增加 revision。公共技能仍只能平台维护，组织 lifecycle API 一律拒绝修改公共记录；平台维护者另走下文离线 CLI 与独立平台审计，不能用组织身份调用。

停用或撤回后，保存 Agent、发布 Agent、新建会话、发送消息和压缩都会检查最新技能状态。Agent 保存事务内与发布 hash 后再次校验，防止检查与写入之间状态变化。已授权并开始的模型调用可以完成；停用不会自动取消在途推理，也不会删除已有聊天历史。

为保证历史可读与取消可用，受信内部会话回调增加 `purpose=read|execute`。read 仅检查最新会话可见性并返回基础描述，不加载技能正文；execute 在发起推理前加载并检查固定技能。Agent 发送/压缩显式请求 execute，历史、运行状态、事件、取消与持久化提交使用 read，始终校验组织和私聊/共享可见性。不能从浏览器直接调用内部接口。

回收在同一 SQLite 写事务中检查草稿与所有历史 AgentVersion 引用，数据库触发器再次阻止带引用正文被回收。不可变 AgentVersion 仍绑定原正文时，即使没有活动会话也不会回收；草稿解除绑定后仍须检查历史版本。本轮未增加历史发布版本删除策略。

回收只把正文改为 `{}`、bytes 改为 0，保留原引用、版本、哈希和审计；释放 8 MiB 正文字节额度与 1,000 个未回收版本额度。身份墓碑继续占 10,000 条总身份额度，防止无限制造回收记录。SQLite 文件大小不保证立即缩小，旧 WAL、备份和磁盘取证擦除仍由运维策略负责，回收不能等同介质安全擦除。

组织状态变更与成功审计同事务，失败回滚状态和正文。未被引用的测试技能才进入正文回收路径，不批量清除现有内容。


本轮生命周期验收：全仓构建通过；全仓常规测试先通过 1,123 项，补充回收释放配额用例后 BFF 全量复验 214 项通过，合计当前 1,124 个不同常规用例通过（6 项 live 跳过）。`pnpm test:skills:saas` 的 4 项真实服务测试通过，覆盖停用拒绝发送、历史/运行只读、恢复、引用阻止回收、撤回回收、410 与同版本重传拒绝。旧技能数据迁移、写入前状态竞态、审计回滚与配额释放通过单测验证。

首次组合 live 因新增拒绝请求计入执行频率而提前触发 429，未计为通过；用例改为验证固定错误码后等待原生产窗口恢复，未调高限流。默认能力开关保持关闭，未新增管理页面、公共生命周期维护入口、沙箱或通用文件工具，也未提交推送。

## 管理入口与平台治理最终验收（2026-12-01）

`pnpm build` 通过；当前 1,136 个不同常规用例通过、6 项 live 按设计跳过（全仓回归后 BFF 全量 220 项、Web 全量 188 项按最终改动复验）。`pnpm test:skills:browser` 的 4 项真实服务测试通过：真实 Chrome 验证了技能上传/安全预览/文件比较、发布分工、Agent 固定绑定/发布/实际私有聊天、生命周期、409 并发冲突、引用阻止回收、公共只读和跨组织/跨页签清理；390px 无横向溢出、无 pageerror，桌面/手机截图已检查。既有 `pnpm test:identity:browser` 的 2 项登录/工作流/API 回归另行通过。

真实 CLI 与单测覆盖公共状态维护、系统 actor、租户上下文拒绝、审计不可变与失败回滚、多个组织的新推理同时停用、草稿/历史引用禁止回收和 平台审计迁移的数据保留。初轮浏览器 fixture 的技能身份不一致、组合环境选择过时模型修订的问题均已修正，失败轮次未算作通过；前端模型目录首页误传空游标已修复并新增回归。

全部真实模型请求使用隔离协议 fixture，未调用收费供应商。能力开关默认关闭；没有实现执行沙箱、通用文件、代码、HTTP 或 MCP 工具，也不将本机通过视为目标部署通过。合入范围包括说明型技能生命周期、管理入口和公共技能治理。
