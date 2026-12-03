# M3：组织会话、聊天与 Memory

更新：2026-11-30。基础聊天服务端代码与本机真实服务验收通过。服务端实现包括个人私有/显式组织共享、固定 Agent 版本聊天、Memory 历史与摘要、消息幂等、取消、SSE、保留期与删除清理。两个聊天开关默认关闭；代码实现、本机真实服务验收和目标部署开放分别记录。

## 访问规则

用户选择同时支持私有与组织共享。创建始终为 private；只有创建者能共享、收回或删除，切换必须携带最新 expectedRevision。admin 不能绕过其他成员的私聊边界。organization 表示同组织且具有 session.read 的成员可读，不代表跨组织或公开链接。

| 操作 | 服务端检查 |
| --- | --- |
| 查询会话、历史、摘要、运行和 SSE | session.read + 可信 issuer/tenant + 创建者或显式组织共享 |
| 创建 | session.create + model.use，创建者来自可信 subject |
| 发送、压缩、取消 | session.send + model.use + 当前可见性 |
| 共享、收回、删除 | session.manage + 创建者本人 + expectedRevision |
| Agent 配置、更新 | agent.edit + 本组织模型引用；无工具/技能 |
| 固定版本发布 | agent.publish + 当前 revision + 模型可用性复查 |

viewer、approver、publisher 可读取自己或组织共享的会话，不能因可读而调用模型。editor、operator 可创建、发送及管理自己的会话，admin 具备这些权限但不跳过私有创建者限制。共享会话中具备发送权限的成员可共同追加消息、压缩和取消当前运行；只有创建者能改变共享状态。publisher 负责发布 Agent，editor 负责编辑，多角色按 M1 规则取并集。

## API 与领域归属

SaaS 使用独立组织接口，不复用旧 /api/sessions 和本机工作台配置接口：

| 接口 | 用途 |
| --- | --- |
| GET/POST /api/organization-agents | 组织 Agent 列表与创建 |
| PUT /api/organization-agents/:id | 更新，必须 expectedRevision |
| GET/POST /api/organization-agents/:id/versions | 固定版本列表与发布 |
| GET/POST /api/organization-sessions | 可见会话分页与创建 |
| GET/DELETE /api/organization-sessions/:id | 摘要与软删除 |
| PATCH /api/organization-sessions/:id/visibility | 显式共享或收回 |
| GET /api/organization-sessions/:id/history | 当前推理线程消息与摘要 |
| POST /api/organization-sessions/:id/messages | 幂等启动聊天，返回 202 与 run |
| POST /api/organization-sessions/:id/compact | 幂等启动压缩，返回 202 与 run |
| GET /api/organization-sessions/:id/runs/:runId | 查询运行 |
| GET /api/organization-sessions/:id/runs/:runId/events | SSE 重放与订阅 |
| POST /api/organization-sessions/:id/runs/:runId/cancel | 显式取消 |

创建会话只接受 title、agentProfileId、agentVersionId。发送只接受 message 与 idempotencyKey；压缩接受 keepRecent（2～20）与 idempotencyKey。不能提交 owner、tenant、resource、thread、指令、工具、技能或真实 API Key。Agent 也只接受固定字段：name、instructions、modelReference，以及更新所需 revision；M4 显式启用后可增加 skillReferences，由服务端解析固定说明型版本。

BFF 领域服务处理角色、可见性、固定版本、并发 revision 与审计；Agent 服务处理运行、事件与 Memory；Mastra 继续负责模型协议及消息存储。组织 Agent 仅支持固定无工具配置，不能借此开放执行型工具或本机试跑；说明型技能按 [M4 独立开关](organization-instruction-skills.md)接入。

## 持久化与归属

产品 SQLite v12 的 organization_sessions 保存可信 issuer/tenant、随机 ID、creator、visibility、revision、标题和固定 Agent profile/version。复合外键与触发器校验版本归属和 profile 匹配，身份及固定绑定不可变。创建/共享/删除与成功审计在同一事务，失败回滚。v13 增加固定 30 天 expires_at 与 memory_cleaned_at 清理回执，旧 v12 记录从创建时间计算到期，不自动延长。

消息不进入产品表，也不迁移本机旧会话。Agent 使用原子替换的 .runtime/organization-chat.json 保存幂等请求、提交意图、事件与运行状态；Mastra LibSQL 保存真正的消息和线程摘要。当前约束单 BFF、单 Agent、独占运行目录，不宣称支持多 Worker 接管。

每次 Agent 访问会先通过受信 /internal/sessions/:id/access 回调读取 BFF 最新可见性及固定 Agent 指令。此内部接口要求服务 Bearer 与单一可信租户 header，不接受 Cookie 认证。公共 API 仍经过 OIDC、组织上下文和同源请求验证。没有进程内永久授权缓存。

## Memory 命名空间

只具备可信租户身份还不能访问 Memory。服务端在获得最新会话描述后建立 runWithSessionMemory 范围；浏览器不能直接建立此上下文。范围再次校验私有创建者，并拒绝嵌套切换 issuer、tenant 或 subject。

ownerId 从可信组织派生；resourceId 从 issuer、tenant、sessionId 派生。Mastra thread/message 主键按组织、会话及逻辑 ID 命名，相同逻辑 ID 不跨组织、issuer 或会话覆盖。映射持久化可信租户快照，本地与租户映射互不可见。Memory 创建、查询、分页、追加、删除和压缩都检查该边界。

共享状态不改变 Memory 的物理身份；因此收回共享无需搬迁消息。访问权始终由最新会话状态决定，不能通过知道 resource/thread 哈希取得权限。旧 AgentHost、SessionStore 和 AgentRuntime 不具备组织私聊授权，因此其会话、历史运行及订阅入口拒绝租户；本地 CLI 保持兼容。

当前只启用基础消息历史和显式摘要。semantic recall、working memory、observational memory 与 vector 索引继续关闭，没有检索 API 允许绕过会话范围。未来开放高级检索必须独立验收。

## 消息顺序、幂等与恢复

同一会话只允许一个运行或提交中的请求，其他请求返回 409 SESSION_BUSY，不在内存里无限排队。不同成员共同使用共享会话也遵守同一个锁和消息顺序。

idempotencyKey 按可信 subject 和会话隔离，持久化 SHA-256 摘要；相同键和内容返回同一 run，内容变化返回 409。推理在持久化准入后才启动，重复请求、刷新、重连或重启不能重复收费调用。每个用户回合和助手回复使用确定性消息 ID；持久化时间单调递增，避免相同毫秒的回合排序反转。

运行阶段为 running → committing → succeeded，或失败/取消。模型结果先以提交意图落盘，再以确定性消息 ID 写入 Mastra，最后写入终态。崩溃后：

- running 不能证明供应商是否执行过，明确记为 SESSION_INTERRUPTED，不自动重跑模型。
- committing 只重试已持久化结果的 Memory 提交，不再次推理。
- 已完成 run 返回原结果；不会把终态重置为 running。

提交故障保留 committing 并在后续读取/恢复时重试；持续存储故障返回服务失败，不能用一条假成功消息掩盖。运行过程中的文本增量属于临时输出，最终状态失败时不作为已完成回合写入会话历史。

模型执行复用 M2 OrganizationTextGenerator：同一 Mastra 原生 SDK、OpenBao、SSRF 出口、超时/取消、并发与消耗预算。聊天历史和摘要一起计入原有 6,000 UTF-8 字节输入限制；过大时明确拒绝，用户须压缩或新建会话，不静默丢弃历史。

## 压缩与删除

压缩从完整用户回合处分界，保留最近回合，较早消息与旧摘要作为历史数据交给无工具模型生成新摘要。摘要没有减小上下文则失败，原线程不变。新线程使用固定目标 ID，保留消息使用确定性副本 ID；重启重试提交不会不断生成孤立摘要线程。成功后切换当前推理线程，原线程暂留在同一会话命名空间，随会话删除/到期统一清理。

删除先使产品元数据不可见，再由每 5 秒扫描的清理服务重试 Agent 清理。30 天到期同样立即拒绝访问，不以清理服务是否成功决定可见性。清理会取消本会话的活动运行，删除所有当前/原始/压缩线程、消息与摘要映射，移除聊天输入、最终文本和事件，仅保留无正文的哈希删除标记。该标记阻止删除竞态中的迟到请求重新创建状态。

Agent 不可用或存储删除失败时，BFF 不写 memory_cleaned_at；服务重启后继续重试。成功后写入清理回执。审计仅保留动作、资源 ID、可信 actor 和幂等键摘要，不保存消息正文、模型 Key、完整供应商错误或摘要内容。

逻辑删除不等于备份介质或 SQLite 空闲页的取证擦除；旧备份、磁盘加密与介质保留须由 M6/M7 运维策略管理。

## SSE 与撤权

启动与订阅分开：先 POST 获得 runId，再 GET 订阅事件。关闭 SSE 只取消订阅，不取消模型执行；取消需要显式调用接口。事件按 run 单调编号并持久化，支持 Last-Event-ID 或 cursor；终态游标重连直接结束，不重触发模型。

BFF 绑定实际 OIDC 会话，注销、组织切换、到期或后通道撤销会关闭活动连接。另每 250 ms 复查 session.read 与最新可见性，收回共享/删除/到期后关闭连接；每次发送块前也复查。Agent 订阅周期性向 BFF 验证最新会话；控制面故障默认关闭订阅。已在撤权前发出的数据无法收回。

模型结果写入前重新验证发起成员仍可访问会话。IdP 注销断开订阅不自动取消已经授权启动的运行；服务端运行仍使用发起时的可信服务身份，运行结果只允许之后仍获准的请求读取。

## 限额与部署

| 项目 | 当前上限 |
| --- | --- |
| 组织 Agent / 固定历史版本 | 100 / 1,000 |
| 组织会话元数据（删除也占额） | 1,000 |
| 会话列表分页 | 默认 50，最多 100 |
| 单会话请求总数 | 200（包括失败与压缩） |
| 全局活动聊天运行 | 10，模型仍受 M2 每组织 2 / 全局 10 上限保护 |
| 单条消息 / 单次模型输出 | 4,000 UTF-8 字节 / 32 KiB |
| 可读取的单线程历史 | 400 条且 JSON 不超过 512 KiB |
| 单会话 / 单组织 / 全局聊天账本 | 2 MiB / 16 MiB / 64 MiB，准入预留终态空间 |
| 文本事件数 | 每 run 最多 128 个增量事件，按至少 256 字符合并后持久化 |

分类 HTTP 限流和 SSE 连接数复用 M1；发送/压缩计执行请求，取消计控制请求。达到容量上限明确返回 429，不删除用户旧内容作隐式腾挪；用户可删除旧会话或新建会话，组织会话目录的物理回收策略继续由后续运维机制管理。

BFF 和 Agent 分别新增开关，默认 disabled：

```dotenv
# BFF，前提为 M2 modelAccess 和 Workflow 均 restricted
BFF_SAAS_CHAT_ACCESS=restricted
# Agent，必须同时有可用的 M2 模型解析器与 MODEL_CONTROL_BASE_URL
AGENT_SAAS_CHAT_ACCESS=restricted
```

服务 Token、HTTPS、OpenBao 两个独立身份与模型控制地址沿用 M2。BFF 内部回调和清理只在显式启用聊天时接通；Agent 显式启用但缺配置会启动失败。聊天 API 完成不代表前端完整工作台已开放，本阶段没有新增聊天管理页面。旧 /api/sessions、/chat、任意工具和全局 Memory API 不向 SaaS 开放。

## 验证命令与范围

```bash
pnpm build
pnpm --workspace-concurrency=1 -r test --maxWorkers=2 --minWorkers=1
pnpm test:sessions:saas
pnpm check:structure
pnpm check:workflow-boundaries
git diff --check
```

真实服务验收使用独立 Keycloak/OpenBao、HTTPS、BFF、独立 Agent 和真实 Mastra/SDK；供应商为隔离协议 fixture，不调用收费模型。覆盖 Agent 编辑/发布权限、私有/共享、越权、并发幂等、历史参与后续推理、SSE 重放、断开/取消、共享收回、摘要与重启、删除后 Mastra 消息/线程和账本清理。高级 Memory 和目标生产部署不计入本机验收。已存在的 LibSQL checkpoint SQLITE_BUSY 警告继续记录，未据此声称修复。


2026-11-30 验收结果：

| 检查 | 结果 |
| --- | --- |
| 全仓构建 | 通过 |
| 全仓常规测试 | 1,107 项通过；6 项 live 跳过 |
| `pnpm test:sessions:saas` | 4 项真实服务测试通过，组合 M2/M3 测试覆盖上述聊天链路 |
| `pnpm test:identity:browser`（指定本机 Chrome） | 既有 Keycloak/API 与真实浏览器用例 2 项通过 |
| 结构、依赖边界与 diff 检查 | 通过 |

聊天链路真实验证限流返回 429 后，在原有窗口结束后恢复；未为验收放宽上限。SSE 注销/共享收回检查确认由服务端断线，客户端截止时间触发不算通过。常规测试另外覆盖 running/committing 恢复分支和到期清理失败后的重试；真实进程重启覆盖已完成回合与摘要的持久化。上述结果不代替生产部署、真实付费模型、聊天页面与并发容量验收。
