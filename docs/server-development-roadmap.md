# Orbit Server 开发路线与进度

> 更新于 2026-12-04。面向共享服务和数据库的对外 SaaS，首批试运行目标为约 10 个组织、峰值 10 个并行运行。

## 当前进度与下一步

**本轮服务端开发收尾至 M6。** M4 说明型技能、M5 单机恢复和 M6 单机运维均已合入 `master`。本地工作台已完成启动展示，M7 上线验收和外部试运行暂缓。[M4 PR](https://github.com/Huuyii-sleeping/Orbit/pull/5) · [M5 PR](https://github.com/Huuyii-sleeping/Orbit/pull/4) · [M6 PR](https://github.com/Huuyii-sleeping/Orbit/pull/10)

当前可以在隔离验收环境中真实登录、选择组织、管理组织模型连接，发布并执行无工具 LLM 工作流，由获授权成员审批。M3 已提供组织 Agent 配置/发布、私有/显式共享聊天、历史、摘要、取消、SSE 与删除清理的独立服务端 API；模型凭据、出口和额度复用 M2。已新增 Agent 管理中的个人私有验证聊天面板，完整聊天产品页与高级 Memory 检索和执行型工具未开放；说明型技能使用 M4 独立开关；工作流、模型、聊天与说明型技能开关仍默认 `disabled`。

M1 尚有真实目标部署验收未完成。这是对外开放前的条件，可以与后续阶段开发同步推进；不能把本地测试通过直接当作生产部署通过。

| 里程碑 | 要交付的能力 | 当前状态 | 完成后用户能做什么 |
| --- | --- | --- | --- |
| [M1](#m1组织权限与最小-workflow-闭环) | 身份、组织权限、受限工作流与审批 | 本地验收通过，目标部署待验收 | 在所属组织内创建、发布、运行和审批纯数据工作流 |
| [M2](#m2模型连接与凭据隔离) | 组织模型连接、密钥、调用与用量边界 | 代码与本机真实服务验收通过，目标部署待验收 | 使用本组织授权的模型生成内容 |
| [M3](#m3session-与-memory-隔离) | Agent 聊天、会话、消息和记忆 | 服务端与本机真实服务验收通过，页面与目标部署待验收 | 在权限范围内聊天、查询历史和使用 Memory |
| [M4](#m4技能文件与工具执行隔离) | 私有技能、文件、工具和执行环境 | 说明型技能、管理入口与平台治理本机验收通过；运行文件、沙箱与工具执行待定 | 使用本组织授权的技能和工具完成任务 |
| [M5](#m5长任务故障恢复与扩容) | 长任务治理、任务接管与扩容 | 单机恢复通过本机验收，目标环境与多 Worker 待验证 | 在约定故障范围内恢复任务，并按实际负载扩容 |
| [M6](#m6可观测性限额与运维) | 监控、告警、审计、配额与恢复演练 | 单机实现和隔离演练通过，目标环境待验收 | 遇到故障可定位、可恢复，组织资源有明确上限 |
| [M7](#m7上线验收与小范围试运行) | 真实部署、故障演练和试运行 | 本轮暂缓 | 在已验收范围内向首批组织提供服务 |

本轮以本地工作台页面正常加载、BFF 存活与就绪检查返回成功、界面显示「运行时已连接」作为展示完成条件。

本页只用 M1～M7 表达阶段，不再增加字母或小编号。每个阶段直接记录目标、任务、交付和验收，执行细节留在相应源码与专题文档。

## M1：组织权限与最小 Workflow 闭环

**状态：代码、真实浏览器与本机小规模负载验收通过；目标部署和生产开放尚未完成。**

**目标：** Alice 在组织 A 编辑并运行工作流，另一位有权限的 Bob 审批；组织 B 的 Mallory 即使知道资源 ID，也不能查看、订阅或操作。重启后归属和审批幂等仍成立。

- [x] 使用成熟 OIDC 组件与 Keycloak Organizations；角色来自签名声明，不接受浏览器自报权限。
- [x] 按 `issuer + tenantId` 隔离草稿、版本、运行和事件，在业务 service 校验查看、编辑、发布、运行、取消及审批权限。
- [x] 记录可信发起人、禁止自审批；草稿写入与成功审计同事务，运行控制保留意图与结果审计。
- [x] 落实输入、执行规模、输出、快照和事件预算，组织运行并发、分类限流与 SSE 连接有明确上限。
- [x] 登录、组织切换、注销、会话到期与 SSE 持续授权形成闭环，旧页面上下文不能错写另一组织。
- [x] SaaS 页面支持草稿保存、修订冲突、发布、运行、同意/拒绝和取消；切换组织清空内存与订阅，不持久化组织草稿缓存。
- [x] 完成真实 Keycloak/HTTPS、浏览器、BFF/Agent 重启、Agent SIGKILL、并发审批和越权回归。
- [x] 验证 10 个组织同时持有 10 个等待审批运行和 10 条 SSE，一分钟 600 次查询全部成功，取消释放与再次启动正常。
- [ ] 在目标环境验收 IdP、域名、TLS、代理路由、后通道注销及角色/成员维护流程。
- [ ] 在目标服务器重现首批规模测试，按实际验收结果启用受限入口；长期运行与整套备份恢复纳入 M6/M7。

**交付：** 可按组织和权限使用的纯数据与人工审批工作流。当前允许 Start、End、Template、Variable、Human Approval、Iteration、Subworkflow，递归检查依赖；模型、HTTP、工具、代码及表达式等未隔离能力仍拒绝。

**验收：** 角色与租户边界、并发一致性、审批幂等、资源预算及会话撤销均有真实回归；目标部署通过后才允许向外部组织开放本阶段的具体接口。

当前部署限定单 BFF、单 Agent，Agent 独占运行目录。每组织 5 个、Agent 总计 50 个未完成运行，waiting 和重启遗留记录计额；SSE 每组织 8 条、进程总计 128 条。HTTP 限流使用进程内窗口，不能当作多副本共享额度。

证据见 [M1 验收记录](m1-acceptance-report.md)、[完整入口与浏览器说明](workflow-authenticated-entrypoint.md)、[组织权限](organization-authorization.md)、[输入与运行资源边界](workflow-resource-boundaries.md)、[组织资源配额](organization-resource-quotas.md)。

## M2：模型连接与凭据隔离

**状态：服务端代码与本机真实服务验收通过；默认关闭，目标部署随 M6/M7 验收后再启用。**

**为什么做：** 客户 A 的运行不能使用客户 B 的密钥，模型地址也不能成为访问服务内网的入口。

- [x] 租户禁止借用本机模型目录、部署别名与环境模型凭据，本地 CLI 保留原有行为。
- [x] 组织连接控制面具备 model.read/manage/use、不可变配置修订、乐观并发、停用恢复、审计事务及存储限额。
- [x] OpenBao KV v2 管理 Key；BFF metadata-only 与执行端 data-only 身份分离，每次固定版本读取、无密钥缓存，撤销与版本失效真实验证通过。
- [x] 发布和启动递归校验固定连接；每次实际调用重新确认停用状态，覆盖审批等待与 Agent 重启恢复。
- [x] 接入 Mastra 原生供应商协议的无工具 LLM，按次临时出口注入 Key，不进入全局 Agent 缓存或工作流快照。
- [x] SSRF 防护覆盖公网 IP 分类、全部 DNS 答案、连接时地址绑定、TLS、同源路径、重定向、代理认证及响应边界。
- [x] 60 秒总时限、取消传播、每组织 2 / 全局 10 并发、20 次/分钟、100 次/UTC 日、输入/输出与 Token 预算落实；未知用量保守占额，结算幂等且持久化。
- [x] 真实 OIDC → BFF → 独立 Agent → OpenBao/HTTPS → Mastra → 隔离模型协议服务全链通过；两组织并发使用各自 Key，SSE、轮换、停用、失败、取消及重启通过。

**验收：** 替换连接 ID 不能越权；模型限流、超时、凭据失效可见且释放资源；取消传播到上游；组织消耗上限在并发下有效。构建、1,088 项常规测试及本机真实服务验收通过；供应商使用隔离 fixture，不消耗真实账户额度。

**交付：** 可显式启用的组织模型 API 和无工具 LLM 工作流。BFF 与 Agent 模型开关默认关闭；组织模型管理页面不在本阶段 Server 范围内。目标 OpenBao 的自动认证续期/再认证、持久化及备份恢复、真实供应商和生产网络/容量继续由 M6/M7 部署验收承接；这些尚未通过，不据此对外开放。

实现、部署配置、额度与完整证据见 [组织模型连接与 OpenBao](organization-model-connections.md)。

## M3：Session 与 Memory 隔离

**状态：基础聊天服务端代码与本机真实服务验收通过；默认关闭，SaaS 聊天页面、目标部署与高级 Memory 检索不计入本阶段已完成范围。**

**为什么做：** 会话列表隔离了，不代表历史、摘要、运行状态和流式事件都已经隔离。

- [x] 同时支持个人私有与显式组织共享：默认私有，只有创建者可共享/收回/删除；管理员不能读取他人私聊。固定 AgentVersion 与模型属于当前组织，工具/技能绑定拒绝。
- [x] 组织 Agent 配置/发布具备独立领域权限、revision、固定版本与审计，受限 API 完成端到端验证。
- [x] Session、Message、Run、Memory 使用一致归属并校验关联；Memory resource/thread/message 命名空间从可信组织和获准会话派生，旧本机入口拒绝租户。
- [x] 历史、发消息、压缩摘要、取消和 SSE 检查访问权限；收回共享和 OIDC 注销关闭活动订阅。高级检索、working/observational memory 和 vector 索引继续关闭。
- [x] 同一会话单运行，subject 隔离的持久化幂等；断开订阅不取消执行，显式取消不写入未完成回合。
- [x] 持久化提交意图与确定性消息 ID；重启后 running 明确失败，不重复推理，committing 仅恢复 Memory 提交。
- [x] 30 天固定保留期与软删除立即拒绝访问，异步重试清理原始/摘要线程、消息、映射、执行输入及事件；失败不写清理回执，哈希删除标记阻止迟到请求重建。
- [x] 输入、历史、输出、事件、活动运行及组织/全局账本有明确限额；模型复用 M2 的凭据、出口和额度机制。

**验收：** 私有/共享权限、跨组织拒绝、并发幂等、历史参与推理、摘要与重启、SSE 重放/撤权/注销、断开与取消、删除后真实 Mastra 数据清理均通过。本机使用真实 Keycloak、OpenBao、HTTPS、BFF、独立 Agent 和 Mastra SDK；供应商使用隔离协议 fixture，没有调用收费模型。

**交付：** 默认关闭的基础组织 Agent 聊天、历史与摘要 API。当前限定单 BFF、单 Agent 独占目录，不宣称多 Worker 或生产性能已验收。SaaS 聊天页面作为后续产品接入项；目标环境与运维验收纳入 M6/M7。

**代码入口：** [organization-sessions.service.ts](../apps/bff/src/sessions/organization-sessions.service.ts)、[organization-chat-service.ts](../apps/agent-cli/src/services/organization-chat-service.ts)、[session-memory.ts](../packages/service-auth/src/session-memory.ts)。完整实现、API 和部署边界见 [组织会话与 Memory](organization-sessions-and-memory.md)。

## M4：技能、文件与工具执行隔离

独立路线见 [M4 实现路线](m4-implementation-roadmap.md)：已完成范围、管理入口与平台治理、沙箱前置条件与各类工具验收。

**状态：说明型技能基础实现与本机验收通过；组织技能生命周期实现与本机验收通过；管理页面与平台公共技能治理实现与本机验收通过。按用户确认，文件隔离仅覆盖技能包文本；沙箱、通用文件工具、代码、HTTP 与 MCP 暂不实施，完整 M4 未完成。**

本轮只交付公共/组织私有目录、安全文本上传、编辑/发布/使用权限、版本与哈希固定，以及组织 Agent 聊天中加载指定说明。包留在 SQLite，不解压到执行目录。实现与验收见 [说明型技能](organization-instruction-skills.md)。

**为什么做：** 工具会产生真实副作用，可能读取文件、访问网络或执行代码。仅有数据库权限不足以约束执行过程。

- [x] 区分平台公共与组织私有说明型技能，隔离元数据、文本包与固定引用；内容留在 SQLite，不进入安装执行目录。
- [x] 说明型包上传、下载、发布与使用分别检查授权；发布内容不可覆盖，写入与成功审计同事务，服务管理 token 不替代用户权限。
- [x] 说明型上传严格校验路径、文件数量、大小、UTF-8 和权限声明；拒绝脚本、链接条目及压缩包，无解压路径。
- [x] Agent 固定技能引用、语义版本与 SHA-256；实际聊天加载获准文本，新技能/Agent 草稿版本不改变旧会话绑定。
- [x] 组织版本支持停用/恢复/不可逆撤回；基于 revision 的并发保护，引用查询、未引用正文回收与审计事务；公共版本另走受部署权限保护的 CLI 与平台审计。
- [x] SaaS 技能管理、纯文本预览、文件比较、Agent 固定绑定与私有验证聊天；平台 CLI 支持公共导入/状态维护、跨组织引用保护和系统操作者审计（本机验收通过）。
- [ ] 每次运行使用受控工作目录，只注入获准的凭据与工具。
- [ ] 采用成熟沙箱/容器方案，限制文件、网络、CPU、内存、进程和执行时间。
- [ ] 对外部副作用定义审批、幂等、重试和失败后的人工处理方式。
- [ ] 取消、超时与异常退出后清理本次运行资源，保留必要审计。

**验收：** 恶意技能无法越出既定边界；跨组织文件和凭据不可读；重试不重复产生不允许重复的外部操作；取消后无遗留执行。

**交付：** 按工具类别逐项开放操作能力。代码执行、任意 HTTP 等能力独立验收，不随其他工具一起默认开放。

## M5：长任务、故障恢复与扩容

**状态：运行历史分页、终态对账、启动索引修复和单机停机恢复通过本机验收。**

**为什么做：** 进程内运行与本地持久化不能直接等同于多 Worker 可靠执行。

- [x] 首批按单 BFF、单 Agent 独占运行目录、约 10 个组织及峰值 10 个并行运行验证。本机 smoke 从发出停止信号到重启后完成可用性检查的门槛为 20 秒。
- [ ] 在目标环境复测混合负载和恢复耗时，确认生产恢复目标。
- [x] 组织工作流运行历史支持分页，SaaS 工作台可加载更早的记录并打开 Runtime 详情。见 [运行列表接口](workflow-authenticated-entrypoint.md#显式启用受限入口)。
- [x] 工作流配置与发布版本以产品库为准，运行状态以 Agent Runtime 为准。刷新分页列表可核实并补写当前页漏收的终态。
- [x] 单机重启时恢复审批等待，执行中断明确失败并释放名额。BFF 预写同一运行 ID，恢复 Agent 已接受但 BFF 写回失败的索引。见 [单机故障处理](workflow-authenticated-entrypoint.md#单机故障处理)。
- [x] 持久化 SaaS Agent 在启动前独占本地运行目录。双进程回归覆盖拒绝并行打开及强制终止后接手。
- [x] 定义单机运行状态、容量拒绝、只读退避重试和启动结果不明时的人工处置。见 [单机运行状态与重试](workflow-authenticated-entrypoint.md#单机运行状态与重试)。
- [ ] 多副本部署时按需求引入成熟队列和共享持久化。
- [ ] 建立领取、租约、心跳和失效接管，防止旧 Worker 接管失效后继续产生副作用。
- [x] 支持单机计划停机。验证 Agent 关闭 SSE、重启后重复审批和并发取消返回同一结果。
- [ ] 如跨主机部署，同步解决登录会话共享、事件回放和连接路由问题。

运行历史本机验收覆盖同时间戳翻页、游标记录删除、组织切换及旧运行详情。全仓构建、常规测试以及真实 Keycloak 和 Chrome 联调通过。

终态对账本机验收用独立 Agent 执行纯数据工作流。测试客户端启动后只请求运行历史，分页请求将 BFF 保存的运行中状态更新为成功。Agent 被强制终止时保留等待审批记录并返回状态未核实标记，重启后原审批可继续。全仓常规测试与两项真实联调通过。

本机用延迟模型 fixture 验证 `SIGKILL` 与 `SIGTERM` 两种中断，覆盖名额释放、审批继续、并发取消和 SSE 关闭。多 Worker 的验收包含接管以及重复领取时的副作用控制。

单机收尾复验通过全仓构建、常规测试及 3 项真实联调。10 个组织同时维持 10 个等待审批运行和 10 条 SSE，60.18 秒内成功查询 600 次，P95 为 114.27 ms，P99 为 969.47 ms。取消释放名额后各组织均可再次启动运行。

**交付：** 有清晰容量和恢复约束的长任务服务。先保持现有模块结构，是否拆服务由实际需求决定。

## M6：可观测性、限额与运维

**单机实现和隔离演练通过。** 目标环境还需验收告警通知、日志与审计保留策略，以及实际数据量下的 RPO、RTO 和恢复。 [运维手册](single-host-operations.md)

**为什么做：** 运行可靠不仅需要避免错误，还需要在错误发生后能发现、定位和恢复。

- [x] 用 `requestId`、`runId` 关联工作流入口、BFF 到 Agent 的代理故障和 Agent 的运行结果。见 [工作流请求追踪](#工作流请求追踪)。
- [x] 关联组织工作流的模型供应商调用，包括供应商 HTTP 状态、耗时、调用结果、用量是否可知与结算结果。
- [x] 明确单机技术日志与业务审计的访问、保留和轮换安排。目标环境仍需配置日志轮换并确认业务审计保留期。
- [x] 导出工作流请求错误率所需计数、延迟分布、运行结果、模型用量、CPU 和内存。当前单机即时准入，以启动延迟观察接收至执行的耗时。
- [x] 区分 BFF 存活和 Agent 就绪，验证 Agent 退出、上游超时、计划停机和重启恢复。见 [服务探针](#服务探针)。
- [x] 提供单机 Prometheus 探针采集和告警规则，覆盖 BFF 不可达、BFF 存活但未就绪及采集失败。见 [单机探针告警](#单机探针告警)。
- [x] 隔离环境验证 Prometheus 到 Alertmanager 的触发和恢复通知。
- [ ] 接入目标环境的关键依赖告警，并确认告警接收人和处理责任。
- [x] 验证现有组织级 API、运行、模型和技能存储限额及并发保护。[配额规则与回归](organization-resource-quotas.md)
- [x] 提供单机备份、升级回滚与凭据轮换手册。完成隔离环境 SQLite、会话、Runtime 以及 OpenBao 文件后端恢复和 Token sink 轮换演练。[单机运维与恢复演练](single-host-operations.md)
- [ ] 确定可接受的数据损失 RPO 和恢复时间 RTO，以演练结果验证；覆盖产品库、会话、Runtime 状态和凭据引用的一致恢复。
- [x] 修复 Runtime 初始化触发器使用额外连接导致的正常停机警告。
- [ ] 目标环境复验外部多连接下的 `SQLITE_BUSY` 和故障恢复。

**验收：** 能从一次请求定位到执行失败原因；单租户高负载不会耗尽共享资源；备份可恢复且符合目标。

**交付：** 可运营、可维护的服务。这些任务从 M1 开始随功能持续落地。

### 服务探针

BFF 的 `GET /api/healthz` 返回 `200`，表示 BFF 进程能响应 HTTP。单机部署可把它用于判断 BFF 是否需要重启。

`GET /api/readyz` 在本地工作台或启用受限 SaaS 工作流时，通过内部服务凭据读取 Agent 的 `GET /ready`。Agent 停机、连接失败或 2 秒内未返回就绪结果时，BFF 返回 `503`。仅开放 SaaS 身份时，就绪探针只确认 BFF 能服务。部署侧单独验证 IdP 登录、数据库读写和模型凭据。

若 BFF 存活返回 `200` 而就绪返回 `503`，在内部网络核对 Agent 进程、服务地址与两端服务凭据，并查看 Agent 启动或停机日志。恢复后重新请求 `/api/readyz`，确认返回 `200` 再恢复工作流流量。

### 单机探针告警

使用 Prometheus 与 Blackbox Exporter，每 15 秒采集两个探针，记录 `probe_success` 和 `probe_duration_seconds`。配置示例假定监控和 BFF 同机，且使用同一网络命名空间。容器部署时，将探针 URL 改为 Exporter 可访问的 BFF 地址，并将采集地址改为 Prometheus 可访问的 Exporter 地址。Exporter 的 `/probe` 只在监控网络开放。两条探针共享同一个部署的 `instance` 标签，每个部署使用独立标签值。[采集配置](../ops/monitoring/prometheus.yml) · [探针配置](../ops/monitoring/blackbox.yml)

| 告警 | 初始阈值 | 排查入口 |
| --- | --- | --- |
| `OrbitBffUnavailable` | 存活探针连续失败 1 分钟 | 排查 BFF 进程、监听地址、代理和到 BFF 的网络。 |
| `OrbitBffNotReady` | BFF 存活且就绪探针连续失败 2 分钟 | 排查 Agent 进程、就绪状态、服务地址和凭据。 |
| `OrbitProbeScrapeFailed` | Prometheus 连续 1 分钟无法采集 | 排查 Exporter、采集地址和到 Exporter 的网络。 |

目标环境由值班负责人确认告警阈值与通知接收人。使用 Alertmanager 时，在 Prometheus 的 `alerting.alertmanagers[].static_configs[].targets` 填写实例地址，再触发一次故障验证通知抵达和恢复通知。规则测试覆盖阈值前后、恢复和 BFF 不可达时避免重复上报就绪故障。[告警规则](../ops/monitoring/service-alerts.yml) · [规则测试](../ops/monitoring/service-alerts.test.yml)

在仓库根目录验证配置和规则。

```sh
promtool check config ops/monitoring/prometheus.yml
promtool test rules ops/monitoring/service-alerts.test.yml
blackbox_exporter --config.file=ops/monitoring/blackbox.yml --config.check
```

### 工作流请求追踪

从工作流接口的响应头 `X-Request-Id` 取得请求 ID，在 BFF 和 Agent 的标准输出中搜索 JSON 日志的 `requestId`。BFF 为请求分配 ID，Agent 在验证服务凭据后接受 BFF 转发的 ID。可用 `runId` 查找同一次运行的启动、审批和取消等不同请求。

`workflow.http` 记录 HTTP 状态、耗时和连接结果，`workflow.upstream_failure` 标记 BFF 到 Agent 的错误响应、超时、连接失败或取消。`workflow.result` 记录 Agent 落盘后的运行终态。日志字段限定为操作、状态、耗时、故障分类和相关 ID。审批正文、凭据、请求参数和异常原文留在日志之外。

`workflow.model_invocation` 在组织工作流的模型调用取得用量预留后记录执行结果。按 `requestId` 或 `runId` 查询，并可用 `invocationId` 核对用量账本。供应商返回 `429` 时，`upstreamStatus` 会保留该状态。若供应商成功响应但用量结算失败，日志会同时记录 `outcome=succeeded` 和 `settlement=failed`，账本继续保留预留量。

## M7：上线验收与小范围试运行

**本轮暂缓上线验收与外部试运行。** 本轮只检查本地工作台启动、页面加载和运行时连接。以下事项留待启动 M7 时执行，首批规模仍按约 10 个组织、峰值 10 个并行运行规划。

**为什么做：** 把开发机上通过的能力放进真实域名、身份提供方和部署环境，确认故障发生后有人能定位、恢复并支持用户。

- [ ] 为计划开放的 API 建立权限与跨租户测试矩阵，包含正常、越权和异常路径。
- [ ] 真实 IdP 验证登录、退出、组织切换、成员移除和权限变化。
- [ ] 使用接近实际业务比例的负载，记录容量边界，不能只用单测耗时推断生产性能。
- [ ] 演练上游模型故障、数据库不可用、磁盘满、进程退出和网络中断。
- [ ] 验证数据删除、凭据轮换、备份恢复与发布回滚。
- [ ] 邀请少量组织试用，记录问题、限额与支持方式，再逐步扩大范围。

**验收：** 开放能力有明确权限、容量、恢复与支持边界，关键故障有可执行处理方式。

**交付：** 范围清晰的小规模 SaaS 发布。订阅收费、账单、发票等商业能力另立需求；开始收费前须单独完成支付与账务设计。

## 当前验收证据

| 检查 | 2026-12-01 开发验收结果 |
| --- | --- |
| `pnpm build` | 全仓构建通过 |
| `pnpm --workspace-concurrency=1 -r test --maxWorkers=2 --minWorkers=1` | 当前 1,136 个不同常规用例通过：全仓回归后 BFF 全量 220 项、Web 全量 188 项按最终改动复验；6 项 live 跳过 |
| `pnpm test:skills:browser` | 4 项 live 通过：OpenBao 2 项、组合 M2/M3/M4 API 与真实 Chrome 技能管理/绑定/聊天 1 项、Keycloak/API 1 项 |
| 平台公共技能 CLI | 隔离真实库导入、列举、状态维护、引用与审计通过；审计失败回滚、系统 actor、公共跨组织引用回收保护及平台审计迁移有回归 |
| `pnpm test:identity:browser` | 既有 Keycloak/API 与真实 Chrome 登录、工作流、审批、取消、修订冲突与组织切换 2 项复验通过 |
| `pnpm check:structure`、`pnpm check:workflow-boundaries` | 通过 |
| `git diff --check` | 通过 |
| M1 历史本地混合负载（2026-11-29，非本轮重测） | 10 组织、10 waiting、10 SSE；60.02 秒、600 次成功查询；P95 69.14 ms、P99 71.46 ms |

组合 M2/M3/M4 验收真实触发已有每分钟执行限流，验证 429 后等待窗口恢复，不为测试提高生产上限。该验收证明功能与隔离行为，不等于聊天并发容量或生产 SLA 已通过。历史 M1 负载仅覆盖纯数据和等待审批，不能外推为模型、工具或 CPU 密集任务。既有 Mastra/LibSQL `SQLITE_BUSY` checkpoint 警告仍记录，未声称修复。目标域名/IdP、长期运行、磁盘满与整套备份恢复尚待验收。

## 进度维护与阶段完成规则

每次从当前 Mx 中选择一个明确目标，完成实现、相关测试与测试数据清理后，更新该阶段的复选框和验收记录。无需再建立更细的阶段编号。

“已实现”“本地验收通过”“目标部署通过”“已开放”是不同状态。只有满足本阶段约定的验收范围才能标记完成；尚未隔离的能力不能通过扩大白名单提前开放。历史记录描述当时的状态，当前进度以本页开头和各 Mx 的状态为准。

开发改动按工作区规则执行构建、对应单元测试与 smoke，并检查目录和依赖边界。仅修改文档时检查事实、链接和差异即可，不重复运行全仓业务测试。

部署配置与当前开放范围以 [SaaS 身份与租户隔离说明](saas-identity.md) 为准，模块职责见 [架构说明](architecture.md)。具体历史测试细节保留在 [M1 验收记录](m1-acceptance-report.md)。

## 代码入口

| 关注点 | 代码或测试入口 |
| --- | --- |
| OIDC 与浏览器 API 白名单 | [identity-http.ts](../apps/bff/src/identity/identity-http.ts) |
| 共享租户上下文、编码与归属比较 | [tenant-context.ts](../packages/service-auth/src/tenant-context.ts) |
| BFF 对 Agent 的 JSON / SSE 调用 | [agent-proxy.service.ts](../apps/bff/src/runtime-connection/agent-proxy.service.ts) |
| Agent HTTP 租户边界 | [agent-tenant.middleware.ts](../apps/agent-cli/src/nest/agent-tenant.middleware.ts) |
| 产品数据库迁移 | [sop-database.ts](../apps/bff/src/storage/sop-database.ts) |
| 组织级 Agent Profile | [agent-profile.repository.ts](../apps/bff/src/agents/agent-profile.repository.ts) |
| BFF 运行控制与归属校验 | [workflow-runs.service.ts](../apps/bff/src/workflow-runs/workflow-runs.service.ts) |
| Runtime 创建、查询、恢复与取消 | [workflow-runtime-adapter.ts](../apps/agent-cli/src/mastra/adapters/workflow-runtime-adapter.ts) |
| Runtime 持久化归属 | [workflow-run-repository.ts](../apps/agent-cli/src/mastra/storage/workflow-run-repository.ts) |
| HTTP 限流与 SSE 槽位 | [tenant-http-limits.ts](../packages/service-auth/src/tenant-http-limits.ts) |
| 控制与草稿写入审计 | [organization-operations.service.ts](../apps/bff/src/identity/organization-operations.service.ts) |
| 活动 SSE 与会话版本 | [session-stream-authorization.ts](../apps/bff/src/identity/session-stream-authorization.ts)、[sqlite-session-store.ts](../apps/bff/src/identity/sqlite-session-store.ts) |
| 真实 Keycloak/HTTPS 验收 | [run-keycloak-smoke.mjs](../scripts/run-keycloak-smoke.mjs)、[keycloak-workflow.test.ts](../apps/bff/test/live/keycloak-workflow.test.ts) |
| SaaS 页面身份与组织门禁 | [IdentityWorkspace.tsx](../apps/web-console/src/features/identity/IdentityWorkspace.tsx)、[TenantWorkflowPage.tsx](../apps/web-console/src/pages/TenantWorkflowPage.tsx) |
| 浏览器与小规模负载验收 | [keycloak-browser.test.mjs](../apps/bff/test/live/keycloak-browser.test.mjs)、[keycloak-capacity.test.ts](../apps/bff/test/live/keycloak-capacity.test.ts) |
| 发布与运行的组织审批策略 | [workflow-approval-policy.ts](../apps/bff/src/identity/workflow-approval-policy.ts) |
| 未隔离节点的拒绝策略 | [tenant-execution-policy.ts](../apps/agent-cli/src/mastra/workflows/tenant-execution-policy.ts) |
| 独立 Agent 进程回归 | [runtime-tenant-boundary.test.ts](../apps/bff/test/smoke/runtime-tenant-boundary.test.ts) |

## 历史交付记录

| 日期 | 本轮交付 | 证据与剩余事项 |
| --- | --- | --- |
| 2026-11-24 | Workflow 服务间租户授权、运行与事件归属、组织 Profile、真实 Agent 重启回归 | 构建与 943 项测试通过；浏览器业务入口、组织内权限及其他执行资源隔离待完成 |
| 2026-11-24 | 建立本路线与 M1 任务清单 | 文档导航已建立，M1 尚未开始 |
| 2026-11-24 | M1 权限基础实现 | 构建、954 项全仓测试及结构/依赖边界检查通过；新增 11 项回归。业务 service 授权接入与真实 IdP 联调仍待完成 |
| 2026-11-24 | M1 业务权限、可信发起人、自审批限制与 v9 控制审计 | 构建、969 项全仓测试及结构/依赖边界检查通过；新增 15 项回归。测试按包串行并限制进程数；输入与资源限制、真实 IdP 全链路验收待完成，浏览器业务入口保持关闭 |
| 2026-11-25 | M1 输入边界：HTTP/JSON 输入和静态展开预算 | 构建、983 项全仓测试及结构/依赖边界检查通过；新增 14 项回归。修正审批策略 smoke 的迭代次数配置以满足既有 1,000 步预算；运行中输出、组织并发/频率、草稿写入审计仍待完成 |
| 2026-11-25 | M1 输出边界：节点/流式输出、frame、事件 journal、产品/原生快照限制 | 构建、1,004 项全仓测试及结构/依赖边界检查通过；新增 21 项回归。覆盖资源失败不重试/不 fallback、容器完整输出计费、预留终态事件、LibSQL INSERT/JSONB 更新拒绝、真实 HTTP/SSE 与重启回放。组织并发/频率、草稿写入审计及完整入口联调待完成，浏览器业务入口仍关闭 |
| 2026-11-26 | M1 配额治理：原子运行准入、分类 HTTP 限流、SSE 连接治理与草稿/模板写入审计 | 构建、1,023 项全仓测试及结构/依赖边界检查通过；新增 19 项回归。覆盖组织/全局额度、waiting 与重启、准备失败撤销、JSON 读取失败拒绝和原子替换、SSE 断线释放、429 传递及审计故障回滚。当前单进程部署范围待验收；M1、生产容量和多副本共享配额未完成，浏览器业务入口仍关闭 |
| 2026-11-27 | M1 提交前验收 | 复核租户身份与归属、权限和审计、输入/输出预算、原子运行配额与 SSE 释放；重新执行全仓构建、1,023 项测试、结构和依赖边界检查及 diff 检查，全部通过。按用户授权验收并提交当前开发分支；M1、生产容量和多副本部署仍待后续验收 |
| 2026-11-27 | M1 完整入口：登录到真实 Runtime 的完整入口、默认关闭的受限白名单、固定组织审批策略 | 构建、1,027 项全仓测试、结构与依赖边界检查通过，新增 4 项回归。覆盖发布、生产运行、重启后原会话审批、SSE 游标回放及注销；修复发布缺少策略解析器，拒绝 SaaS 草稿自报未知策略。活动 SSE 持续授权、真实 IdP/HTTPS、前端与容量验收仍待完成 |
| 2026-11-27 | M1 撤权验证：活动 SSE 持续授权、会话版本迁移与真实 Keycloak/HTTPS 验收 | 构建、1,033 项全仓测试（live 另有 1 项跳过）和独立 Keycloak live 1 项通过；新增 6 项会话回归。复现并修复组织切换不断线、已发送响应后重复写 header、sid/sub 误伤其他会话；真实组织、降权、成员移除、签名注销与 Secure Cookie 均验收。默认业务开关仍关闭，目标环境、页面与容量仍待验收 |
| 2026-11-27 | M1 完整复验与并发问题修复 | 1,035 项常规测试与独立真实 Keycloak/HTTPS live 通过。新增发布修订竞态和审批终态持久化窗口回归；真实服务验证 8 次并发启动仅接受 5 次、SSE 8/9 边界、SIGKILL 恢复、4 次同决定并发审批、300 次查询突发与限流隔离。autosave 精确入口修复；页面认证/组织接入、目标环境与生产容量仍未完成 |
| 2026-11-28 | M1 受限 SaaS 页面、陈旧组织请求防护与首批规模验收 | 构建、1,041 项常规测试、结构/边界检查通过；独立真实浏览器与容量命令均通过（共 3 个不同 live 用例）。页面验证真实登录、修订冲突、发布/审批/取消、跨组织/多页签清理和模式读取故障默认拒绝；10 组织、10 waiting、10 SSE、一分钟 600 次成功查询，取消释放与再启动通过。目标域名/IdP/代理、长期运行与生产容量仍待验收，默认开关保持关闭；详见 M1 验收记录 |
| 2026-11-29 | 统一 M1～M7 路线与当前进度 | 不再细分阶段编号；明确下一步 M2、M1 目标部署收尾及 M6 持续建设，修正过时的页面与测试状态。本次仅修改文档，链接、阶段编号和差异检查通过 |
| 2026-11-29 | M1 本机真实服务环境验收 | 用户确认范围后，构建、1,041 项常规测试及真实 API/浏览器/容量共 3 项 live 全部通过；10 组织、10 waiting、10 SSE、600 次查询成功，P95 908.87 ms、P99 2,816.32 ms。记录尾延迟与测试环境限制；目标部署仍待验收。详见 [本轮记录](m1-acceptance-report.md#2026-11-29-本机真实服务环境验收) |
| 2026-11-29 | M2 本机模型与租户调用的拒绝边界 | 先用 4 项失败回归复现租户可解析本机连接/服务环境密钥的问题，再在目录与仓库增加可信租户检查。最终新增 5 项回归，构建、1,046 项常规测试及结构/依赖检查通过；3 项 live 未在本轮执行。组织专属连接、凭据托管与模型开放仍待完成 |
| 2026-11-29 | M2 组织连接控制面与 OpenBao 固定版本引用 | 产品库 v10、model.read/manage/use、不可变配置修订、乐观并发、停用恢复、审计事务和组织存储限额完成；OpenBao KV v2 metadata 最小权限、Token 轮换与版本失效真实验证通过。构建、1,059 项常规测试、OpenBao live 1 项与 Keycloak live 1 项通过，普通测试 4 项 live 跳过。模型 HTTP 与 LLM 继续关闭；执行端、SSRF、用量额度仍待实现 |
| 2026-11-29 | M2 已实现范围全流程复验 | 构建、1,059 项常规测试、OpenBao 控制面 live 1 项与 Keycloak/API/浏览器/容量 live 3 项通过；补齐真实 HTTP 停用恢复、跨 issuer、权限和无效输入验证。10 组织 600 次查询全成功，P95 85.18 ms、P99 197.54 ms；M2 模型执行链路仍未实现，不标记整阶段完成 |
| 2026-11-29 | M2 发布/启动模型引用校验与执行端读取适配 | 递归校验组织固定修订，拒绝别名、跨组织/issuer 和停用连接；发布 hash 后复查，启动独立要求 model.use。共享 OpenBao 适配及 Agent reader 按固定版本读取，独立 data-only ACL、撤销/轮换、版本失效真实验证通过。构建、1,067 项常规测试、OpenBao live 2 项及 Keycloak live 1 项通过；普通测试 5 项 live 跳过。读取器尚未装配 Mastra，SSRF、额度及模型全链路仍待完成 |
| 2026-11-29 | M2 无工具模型执行与完整保障验收 | 组织解析、独立 OpenBao Key、按次 Mastra 原生协议出口、连接时 DNS/IP/TLS/重定向防护、60 秒取消/超时、SQLite 原子额度与未知用量账本完成。构建、1,088 常规测试、M2/OpenBao/Keycloak 4 项 live 通过；真实 Chrome 复验与 10 组织容量用例通过，缺失浏览器开发依赖已补齐。两组织密钥隔离、等待审批后停用、重启恢复与 Key 未落盘通过。默认开关关闭，目标部署/M6 运维和 M3 聊天隔离待继续 |
| 2026-11-29 | M3 私有/显式共享会话与 Memory 授权基础 | 根据用户选择同时支持两种可见性；v12 会话表、固定组织 AgentVersion 关联、创建者管理、revision 与事务审计完成。Memory 必须具有具体会话授权，thread/message ID 按组织和会话命名；旧 Host/SessionStore/Agent Runtime 拒绝租户。构建、1,097 项常规测试与 M2/OpenBao/Keycloak 4 项 live 回归通过。聊天/压缩/SSE 与清理尚未接通，不标记 M3 完成，不扩大 SaaS 白名单 |
| 2026-11-30 | M3 基础组织聊天、历史与摘要服务端闭环 | v13 保留期、组织 Agent 权限与固定发布、私有/共享会话、幂等单运行、可恢复提交、SSE 撤权/注销与重放、摘要/重启及删除重试清理完成。构建、1,107 项常规测试、4 项组合真实服务 live 和 2 项真实浏览器/API 回归通过；结构与边界检查通过。默认关闭，未新增聊天页面；高级检索、目标部署和多 Worker 不在已验收范围，下一步 M4 |
| 2026-11-30 | M4 本轮说明型技能与固定绑定 | 用户明确本轮不做沙箱和执行工具。v14 私有/公共文本目录、严格上传、skill.read/edit/publish/use、不可变发布、Agent 固定引用/版本/哈希与聊天实际加载完成；全仓构建、1,114 项常规测试、4 项真实服务 live 和公共导入 CLI 通过。开关默认关闭，完整 M4、管理页面、生命周期回收及目标部署未完成 |
| 2026-11-30 | M4 当前技能与包内文本文件隔离复验 | 补测复现并修复分页 scope/limit 与发布哈希隐式类型转换，畸形输入明确返回 400；增加路径大小写/编码/非法 Unicode 和 SQLite 重启、备份恢复回归。构建、1,116 项常规测试与 4 项真实服务 live 通过。用户确认暂不扩展沙箱和通用文件工具；完整 M4 与目标部署仍未完成 |
| 2026-11-30 | M4 组合上下文预算修复 | 先用失败回归复现“指令与技能分别合法、合计超过模型预算仍可保存发布”。新增领域组合校验并覆盖保存、发布、会话创建和旧会话内部回调；复用共享模型上限、按 UTF-8 计算。构建、1,118 项常规测试与 4 项真实服务 live 通过，未扩展执行能力或修改历史版本 |
| 2026-12-01 | 提交前复验与 Runtime 关闭修复 | Runtime 快照触发器复用同一 LibSQL client，正常创建/关闭/重开回归不再有 checkpoint 警告；显式多连接压力用例仍记录锁竞争。全仓构建与 1,118 项常规测试通过。真实注销验收改为先确认 BFF 收到 Keycloak 异步撤销，再检查 2 秒内服务端断流，客户端超时不计成功；真实服务最终结果见专题记录 |
| 2026-12-01 | 提交前最终真实服务验收 | 4 项 live 全部通过，组合 M2/M3/M4 95.49 秒、Keycloak/API 11.90 秒；多会话逐 sid 官方注销、撤销后 SSE 关闭及限流恢复通过。全仓构建与 1,118 项常规测试、Runtime 关闭定向回归及结构/边界检查通过。生产 IdP 批量注销、外部多连接锁竞争和目标部署仍待验收 |
| 2026-12-01 | M4 组织技能生命周期 | 技能状态与 revision、停用/恢复/不可逆撤回、组织 Agent 引用查询与未引用正文回收完成；事务审计、数据库引用保护、保存/发布状态复查与 read/execute 内部授权分离。构建、当前 1,124 个不同常规用例和 4 项真实服务 live 通过；新增拒绝请求触发原有限流的测试已验证窗口恢复。管理页面、公共生命周期维护、沙箱及通用文件工具未实施 |
| 2026-12-01 | M4 管理入口与平台公共技能治理 | SaaS 技能上传/纯文本预览/文件比较、引用与生命周期操作、Agent 草稿/固定发布和个人私有验证聊天完成；平台 CLI 使用系统账号并同事务写审计，平台审计迁移保护公共跨组织引用。构建、当前 1,136 个不同常规用例、4 项组合真实服务/管理浏览器验收及 2 项既有身份/工作流浏览器/API 通过；默认关闭，沙箱、完整聊天产品和目标部署未完成 |
