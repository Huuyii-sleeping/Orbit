# Orbit 开发路线

> 更新：2026-11-30。阶段 A、B 与阶段 C 的本地手动 SOP 核心闭环已完成真实 DeepSeek 验收，可以收尾并进入阶段 D。用量聚合、其他供应商云端验证和 SaaS 业务开放分别后续推进。

## 1. 我们要做的产品

**一个多 Agent 工作台：把职责明确、可配置、可测试的 Agent 组合成 SOP，最终由主 Agent 根据一句话需求生成配置与流程草稿。**

用户最终可以说：

> 示例需求：“把这段英文资料翻译成中文，检查术语和遗漏，最后整理成报告。”

工作台帮助用户选择或创建三个 Agent，配置模型和能力，连接数据，展示可检查的流程，试跑后再发布。

```mermaid
flowchart LR
    A[创建与配置 Agent] --> B[独立试跑与发布版本]
    B --> C[手动连接多个 Agent]
    C --> D[SOP 综合测试与发布]
    D --> E[一句话生成流程草稿]
    E --> F[主 Agent 提议创建和配置 Agent]
```

这是产品推进顺序。手动编排已有基础实现，后续工作应复用它；不能把图中的每一步都理解为从零开发。

## 2. 之前已经确定的取舍

| 决策 | 开发时怎样执行 |
| --- | --- |
| 先把单 Agent 做可靠，再做组合和自动编排 | 每个 Agent 先独立试跑，再纳入 SOP 综合验收 |
| 保留核心功能，持续精简 | 保留 Agent、对话、技能与 SOP；不恢复历史 PRD、OpenSpec 流程和无用包装层 |
| 复用 Mastra 的框架能力 | 模型协议、Agent 推理与工具循环、MCP、Workflow、Memory 使用框架；Orbit 管配置、权限、版本和产品体验 |
| 模型配置集中复用 | Mastra 供应商接入方式、模型 ID、地址和密钥在模型配置中管理；Agent 保存连接引用 |
| 配置界面清楚分层 | 常用配置直接展示，权限和输出等高级配置按用途收拢；不将所有字段堆在同一层 |
| 先理清依赖，再做功能回归 | Web → BFF → Runtime Ports → Mastra；共享契约放 packages，框架细节留在 Agent 适配层 |
| 保持小步交付 | 一个明确目标 → 实现与回归 → 人工验收；不为开发路线额外引入繁重流程 |

**建议继续采用的设计方向：主 Agent 先在规划阶段生成可检查的草稿，运行阶段执行固定版本的流程。** 这承接此前讨论，但自然语言编排尚未实现。运行时自由派发、动态 handoff 留到后续单独验证。

## 3. 当前到了哪里

| 领域 | 当前实现 | 仍需推进 |
| --- | --- | --- |
| Agent 卡片 | 创建、编辑；职责、模型、工具白名单、技能与输出配置 | 用实际任务确认配置行为，积累可重复的验收用例 |
| 独立试跑 | 测已保存草稿或发布版本；配置身份、历史记录、取消、错误与结构化结果展示 | 批量用例、质量评估与版本对比，按实际需求逐步补齐 |
| 版本 | 从保存的配置生成不可变版本；SOP 可绑定固定版本 | 验证改草稿、改模型连接后，既有 SOP 仍使用原绑定 |
| 模型 | Mastra 注册表动态接入目录、搜索与通用 OpenAI 兼容；连接增改、软删除与恢复 | 针对可用账户做真实调用验证；协议支持不等于账户、额度和工具能力可用 |
| CLI 与卡片 | 共用 Mastra 执行路径；显式 Agent 职责与工具策略已有隔离处理 | 每次调整公共 Runtime 时继续做交叉回归 |
| 手动 SOP | Agent 节点、输入绑定、图校验、运行、节点事件、暂停与恢复等基础 | 让用户容易连接、排查并重复验证多个不同 Agent |
| 多 Agent 协作 | 串行、条件、异构并行及复杂嵌套已完成真实 DeepSeek 业务验收，取消与审批暂停后的重启恢复均通过 | 其他供应商云端业务验证；活动请求崩溃后的续跑不在本轮承诺范围 |
| 异构并行 | collect Parallel/Merge 已开放，支持并发限制、结果汇总及父取消；`parallelFailFast` 仍关闭 | 框架活动 sibling 取消缺口解决后再评估 fail-fast |
| 一句话编排 | 本次未找到完整生成、诊断回灌和落草稿的产品入口 | 在手动协作闭环稳定后建设 |
| SaaS | 已有身份入口、个人配置隔离，以及 SOP / AgentVersion 租户存储基础 | 核心业务 API 尚未开放完整 SaaS 能力，不能视为多租户工作台已完成 |

旧讨论中的“Agent 运行字段全部硬编码”“没有发布入口”等结论已过时。现在模型、工具权限和输出格式来自 Agent 配置，发布与试跑也已有入口，不应重复建设。

## 4. 接下来按这个顺序推进

### 阶段 A：完成单 Agent 的业务验收

**目标：用户填的配置，确实决定 Agent 的行为。** 当前重点是验证和补缺陷。

用同一条“翻译 → 审校 → 报告”案例，分别建立三个职责不同的 Agent。先使用默认文本输出；需要字段交接时再设置高级输出格式，避免一开始增加操作负担。

- [x] 翻译 Agent：只按职责翻译，不回答默认“介绍自己”的试跑任务。
- [x] 审校 Agent：检查译文，返回问题与修改建议。
- [x] 报告 Agent：根据译文和审校结果生成报告。
- [x] 确认未保存修改会阻止草稿试跑；切换配置、试跑和版本页不丢输入。
- [x] 验证允许与未授权工具的真实执行差异、技能指令生效及输出格式错误。
- [x] 发布 v1，修改草稿与模型连接，重新试跑 v1，确认仍使用旧配置。
- [x] 覆盖无模型、无效密钥、额度不足、超时和取消，页面给出可理解的结果。

**完成标准：** 三个 Agent 都有可追溯的独立试跑记录；记录能对应输入、固定配置和结果。确定性行为用断言验证，翻译质量按明确标准人工检查；不要求模型逐字一致。

**本轮验收记录（2026-11-25）：** 使用隔离本地工作区与现有 `deepseek-flash` 连接，没有修改用户原始 Agent 和模型配置。

| 独立任务 | 实际检查 | 运行 ID |
| --- | --- | --- |
| 翻译 | 保留 Orbit、120、12%、2025；没有自我介绍 | c1eff75a-68d0-4a08-9774-a3da1b58f54c |
| 审校 | 指出 120 被误译为 12，给出修订建议 | 0ca5da65-6990-4a86-9918-fe45b6c1b5b4 |
| 报告 | 结合译文和审校生成摘要、问题、建议，并指出输入版本不一致 | 3fcf6e5c-1001-4dcd-a531-e2ae8c3c0da5 |
| 固定 v1 | 修改草稿职责与连接修订后，v1 仍使用原模型引用和哈希，保持翻译职责 | 6157f08c-daf7-4e68-92b1-0ba13b44e76c |

确定性回归使用真实 Mastra、SDK 和工具执行，仅模拟模型 HTTP：验证技能注入、授权工具执行一次/未授权不暴露工具、输出 schema 错误、无效密钥、额度不足、超时、父子取消与后续恢复。浏览器验证空输入、未保存拦截、切页保留、历史追溯、缺模型提示和 785px 窄屏。真实模型只验收业务质量与版本固定；没有故意消耗账户额度制造限额错误。

本轮补缺陷：移除强制写入的试跑默认任务；Web 保存携带 revision，冲突返回 409 并保留本地编辑；解释常见模型错误；取消接口返回完成后的快照，防止旧响应、SSE 回放与旧查询把终态改回运行中。测试数据在清理前保存去敏证据到 `/tmp/orbit-stage-a-acceptance.json` 与 `/tmp/orbit-stage-a-*.jpg`；隔离工作区及凭据副本已删除，仓库不纳入运行数据。

本轮验证通过：`pnpm build`；Web 190 项、BFF 104 项、Agent 575 项、workflow-core 54 项；`pnpm check:structure`、`pnpm check:workflow-boundaries` 和 `git diff --check`。BFF controller 测试在清理连接后又单独通过。阶段 A 本地模式暂无阻塞项；多模型全供应商真实质量与多租户业务开放不属于本轮完成范围。

### 阶段 B：打通手动多 Agent SOP 的真实闭环

**目标：用户可以把已验证的 Agent 接起来，清楚看到交接和失败位置。**

以下是待验收的产品案例，字段与内容是示例：

```mermaid
flowchart LR
    S[输入英文原文] --> T[翻译 Agent v1]
    T --> R[审校 Agent v1]
    T --> W[报告 Agent v1]
    R --> W
    W --> E[最终报告]
```

图中的两条报告输入表示数据依赖，不表示已开放 Parallel/Merge；首个版本仍按翻译、审校、报告的顺序执行。

- [x] 在画布中选择三个已发布 AgentVersion，完成输入绑定并运行。
- [x] 报告 Agent 同时拿到译文和审校结果，不能靠用户再次复制粘贴交接。
- [x] 明确显示每个节点使用的 Agent 版本、输入、输出、耗时和错误。
- [x] 检查结构化字段选择与发布校验；字段写错时尽量在运行前指出。
- [x] 将某个 Agent 改为不符合输出格式，确认失败定位到该节点且下游行为明确。
- [x] 验证父流程取消会传播到活动 Agent，刷新后能继续查看运行结果。
- [x] SOP 发布后修改 Agent 草稿，确认流程仍绑定原版本。

**完成标准：** 从 UI 创建并运行一个三 Agent SOP，成功和失败路径都能解释；本地模拟回归与真实模型验收分开记录。

**本轮验收记录（2026-11-27）：** 在隔离本地工作区使用已配置的 `deepseek-flash` 连接，未修改用户原始 Agent、模型配置和运行数据。画布手动创建 5 节点流程（开始 → 翻译 v1 → 审校 v1 → 报告 v1 → 结束），并通过变量选择器绑定 `报告.translation = 翻译.result.text`、`报告.review = 审校.result.text`。

| 验收路径 | 证据 | 运行 ID |
| --- | --- | --- |
| 真实成功 | DeepSeek 三 Agent 串行运行；报告 Trace 同时显示译文和审校输入、固定版本、输出及耗时 | `ae7c25ad-e785-4a45-91cc-3c3543056fcc` |
| 发布版固定 | 发布 SOP v1 后修改翻译 Agent 草稿，生产运行仍使用 AgentVersion `5294ae58-3471-4844-aa79-0ad2115fbf2a` | `ae7c25ad-e785-4a45-91cc-3c3543056fcc` |
| 输出失败 | 审校 v3 故意返回错误字段，审校节点显示 `WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID`，报告和结束节点跳过，界面可展开字段诊断 | `60265c9e-c4bc-479a-a63b-dc0d6bf03371` |
| 父取消 | 真实 DeepSeek 运行取消后，父节点、下游节点和 Agent child run 都收敛为 `cancelled`；刷新后历史仍可选择 | `1f116b0c-55ee-467d-8f29-6c9417cdbc37` |

页面刷新后通过「最近运行」重新读取历史；窄屏检查确认运行输入、执行轨道和 Trace 可见。共享 Runtime 回归使用真实 Mastra 与 SDK、模拟模型 HTTP，验证字段交接、schema 阻断、取消传播和后续恢复。全量通过：Agent 580 项、Web 195 项、BFF 106 项、workflow-core 56 项；`pnpm build`、`pnpm check:structure`、`pnpm check:workflow-boundaries` 和 `git diff --check` 通过。并发压力用例曾在全量高负载下超过默认 5 秒，单独重跑及限并发全量均通过；该测试不代表产品功能失败。

本轮补齐：Agent 输出 schema 字段选择与引用校验；`node.input` 共享事件和固定 Agent 版本追溯；服务端近期运行接口；历史日志完整回放；历史发布版重新运行；取消异常与 child run 终态映射；schema 错误解释和字段诊断。输入、版本摘要复用现有运行投影存储，不增加数据库迁移。

验收范围为本地串行多 Agent；模型质量只验证当前 DeepSeek 账户。Parallel/Merge、自由 handoff 和 SaaS 业务开放仍按后续阶段推进。初次验收发现工作流列表缺少服务端版本解析器，可能将有效 Agent 流程误标为「待完善」，已在下述补充修复中解决。

去敏证据保存在 `/tmp/orbit-stage-b-acceptance.json`、`/tmp/orbit-stage-b-success.jpg`、`/tmp/orbit-stage-b-failure.jpg` 和 `/tmp/orbit-stage-b-cancel.jpg`。本轮隔离服务与含凭据副本的临时工作区在验收结束后清理，运行数据不纳入仓库。

**多场景补充验收：** 3 种业务流程共 24 次真实运行、9 次错误配置预检；确定性矩阵独立重复 3 轮，共 135 次流程运行。扩大测试发现并修复重试子运行终态悬挂和成功后旧错误残留，详细输入、逐项断言、复现命令见 [多 Agent 验收记录](multi-agent-qa.md)。

**遗留问题修复与复验：** 列表、发布及导入预检复用同一服务端校验，解析固定 Agent/Workflow 版本并执行生产能力门禁；列表核对 revision，接口失败明确显示并允许刷新。压力用例按三批执行及回放设置总时限，单批 5/10 秒门槛未变。默认全量 Agent 593 项、BFF 107 项、Web 200 项、workflow-core 57 项通过；构建、结构及边界检查通过。多 Agent 矩阵与压力用例另独立复跑三轮，全过。隔离浏览器验证有效/失效流程、服务中断及刷新恢复；本次复验未调用云模型。

**下一步：** 阶段 C 已实现条件分支与 collect 并行，先验收下述结果，再继续结构化输出可靠性及云模型业务验证。

### 阶段 C：完善协作能力与稳定性

**目标：在串行闭环可靠后，增加真正有用途的组合形状。**

1. 条件分支：例如审校无问题直接出报告，有问题走修订节点；明确输入和分支结果。
2. 输出可靠性：已提供默认兼容模式与显式 Mastra 结构化输出模式；复用框架下发格式约束并读取结构化结果，保留运行后的 schema 校验。供应商可能使用 JSON Schema、JSON 模式或受约束工具调用，不承诺所有模型都有模型端严格 Schema 校验。
3. 异构并行：已拆分 `parallelMerge` 与 `parallelFailFast`；collect 开放，fail-fast 的 sibling 取消缺口未解决前保持关闭。
4. 运行观测：围绕实际排错需要补运行详情、版本对照和资源统计；上游未返回 token 用量时显示未知，不能当作零消耗。

**完成标准：** 每新增一种协作方式，都有对应成功、失败、取消及必要的恢复用例；不能绕过现有发布门禁。

**本轮完成（2026-11-28，待用户验收）：** 条件支持变量绑定、是/否判断、多路规则的增删排序和兜底；修复默认总走 true 的问题。collect 并行支持不同 Agent 同时执行、限流、两种聚合形式、分支错误收集和父取消。扩大测试修复失败节点被原生 success 误标，以及同实例旧 attempt 回退的问题。20 项协作用例与原 13 项矩阵独立重复三轮全部通过；另以完整 Web/BFF/Agent Service、本地供应商端点发布并运行 3 条路径，重启服务后读取历史未重复调用模型。详细命令、覆盖范围和文件归属见 [多 Agent 验收记录](multi-agent-qa.md)。

**提交前交叉 QA：** 原协作与矩阵加新增 11 项边界场景，44 项独立重复三轮全部通过；全仓构建与 1,028 项测试通过。修复嵌套并行 child 身份冲突、分支内条件直达 Merge 时出口丢失、显式 null 绑定被替换，以及父并行节点过早显示成功。浏览器验证草稿修改与原发布版本重跑隔离。双层 foreach 同机额外耗时约 4.6–9.2 秒，记录为后续性能优化项；详见验收记录的“提交前交叉 QA”。

**本轮继续完成（2026-11-29，待用户验收）：**

- Agent 高级输出配置新增「兼容模式 / Mastra 结构化输出」，旧配置默认兼容；设置随不可变 AgentVersion 和独立试跑身份固定，SOP 使用版本设置，不从节点或草稿另行覆盖。
- 使用 Mastra 内置 `structuredOutput`、`toStandardSchema` 和最终 `object`，无需自建供应商 Adapter、JSON 修复器或二次整理 Agent；错误显式失败，不自动补发降级请求。框架按各供应商执行格式约束，Orbit 保留最终 Schema 校验和原节点重试策略。
- 完成 5 种协议的生成/流式回归，覆盖工具循环、无效结果、格式拒绝、取消后恢复、模式交替隔离，以及结构化 Agent 的串行、条件、混合并行与重试；58 项交叉测试通过。全仓构建、1,057 项测试与结构/依赖边界检查通过。
- 运行展示 CR 已修复：运行定义保存与只读预览、实例/attempt Trace、并行父状态、表单保留、主题对比度。完整 Web/BFF/Agent 服务加本地供应商端点验证配置保存、固定版本隔离、成功、失败和恢复；未使用付费云模型。

**真实模型补验（2026-11-29）：** 使用当前 `deepseek-flash` 账户，显式 DeepSeek 原生连接的独立翻译、三 Agent 发布版串行、条件 true/false、三 Agent 并行审查与汇总通过。真实结果准确指出 120→12 和遗漏的 12%。现有 OpenAI 兼容连接默认 prompt 模式可用，但结构化模式下的 `json_schema` 被上游拒绝；不能将原生连接的通过结论套到原连接。原连接未改动；后续已将 Mastra 动态供应商目录接入 UI，并通过新配置路径真实复验。细节与 run ID 见 [真实验收记录](multi-agent-qa.md)。

**手动 SOP 收尾（2026-11-30）：** 11 类复杂真实场景最终全部通过，包括两层 Iteration/Parallel、Loop 两轮、并行内条件与修订、部分失败和超时汇总、固定 Subworkflow、活动父子取消、人工拒绝，以及审批暂停后 SIGKILL Agent / 重启 BFF 后恢复且不重放。修复循环与子流程生命周期、共享 JSON 运行映射写入丢失，以及本地人工审批无法发布；页面复查不再显示悬挂循环实例。详细运行 ID、初次失败和回归见 [复杂真实验收](multi-agent-qa.md)。

**下一步：** 可以进入阶段 D 的一句话生成 SOP 草稿。token 用量聚合保留为独立改进，缺失字段显示未知。fail-fast、活动模型请求崩溃后的自动续跑、多进程共享运行目录及 SaaS 业务开放不纳入手动核心闭环的通过结论。

### 阶段 D：一句话生成 SOP 草稿

**目标：主 Agent 把需求转换成用户能检查和编辑的流程。**

```mermaid
flowchart TD
    U[用户需求] --> C[读取可用 AgentVersion 与节点能力]
    C --> G[生成候选流程]
    G --> V[现有契约与图校验]
    V -->|通过| D[保存为新草稿并展示]
    V -->|失败且未超过次数上限| R[将 diagnostics 回传模型]
    R --> G
    V -->|修复次数耗尽| X[显示失败原因与候选内容]
    D --> H[用户检查、试跑、发布]
```

首版范围：复用已有 Agent 发布版本；先支持 start、agent、end，再按需要加 condition。候选数据经受控转换落为标准 WorkflowDraft，所有引用和图结构都必须经过现有校验。

- [ ] 只向主 Agent 提供可访问的配置摘要、节点规范与版本信息，不传 API Key。
- [ ] 生成节点、连线和输入映射；缺失必要能力时明确指出，不能编造 AgentVersion ID。
- [ ] 有限次诊断回灌；失败必须可见，候选内容不能标成可运行流程。
- [ ] 默认创建新草稿，不覆盖既有流程，不自动发布或调用业务工具。
- [ ] 给用户展示选择这些 Agent 的理由、待补配置和验证结果。

**完成标准：** 针对一组固定需求，生成的流程能通过校验、可在画布修改、可试跑；失败场景也可理解。

### 阶段 E：主 Agent 帮助创建和配置 Agent

**目标：目录缺少合适 Agent 时，主 Agent 能提议并生成 Agent 草稿，再组合成 SOP。**

扩展阶段 D：输出职责、建议模型引用、最小工具权限、技能建议和输出契约；先让用户审阅草稿，完成独立试跑与发布，再将固定版本绑定进 SOP。凭据由用户通过现有模型配置入口提供。

**完成标准：** 从一句话需求走到 Agent 草稿、独立测试、版本和 SOP 草稿的可追溯闭环；用户能调整每一步。运行时自主 handoff、动态创建子任务与长期团队协作另立后续目标，不直接混入首版自动编排。

## 5. SaaS 上线支线：与产品闭环分开验收

仓库最近新增的身份与租户改造属于上线基础。它不改变多 Agent 工作台的目标，但决定哪些能力可以向外部用户开放。

当前 SaaS 模式仅开放已隔离的身份与个人配置接口；其余业务接口仍受门禁限制。SOP 和 AgentVersion 的存储隔离完成，不代表对应 API 与执行链已经全程隔离。

后续按依赖推进：AgentProfile 与 WorkflowRun 归属 → 跨存储引用 → Runtime / Memory / SSE / 审计归属 → 模型凭据、工具工作目录及技能资源隔离。每个领域验证越权访问后，再逐项开放 API；细节以 [SaaS 身份说明](saas-identity.md) 为准。

如果当前迭代以对外 SaaS 为交付目标，应优先完成它所依赖的隔离工作；本地模式可以继续验证阶段 A、B。不要为演示业务闭环临时放开 SaaS 门禁。

## 6. 开发时从哪里进入

| 要改的内容 | 入口 |
| --- | --- |
| Agent 配置与试跑 UI | [Agent 功能目录](../apps/web-console/src/features/agents/) |
| 模型配置 UI | [设置组件](../apps/web-console/src/features/settings/components/) |
| Agent 快照、发布与独立试跑 | [AgentVersionService](../apps/bff/src/agents/agent-version.service.ts)、[AgentWorkbenchService](../apps/bff/src/agents/agent-workbench.service.ts) |
| 共享 Agent 配置和输出契约 | [agent-configuration.ts](../packages/workflow-core/src/contracts/agent-configuration.ts) |
| 模型连接与 Mastra 解析 | [mastra/models](../apps/agent-cli/src/mastra/models/)、[ModelConnectionStore](../apps/agent-cli/src/services/model-connection-store.ts) |
| SOP 编辑与绑定交互 | [SOP 功能目录](../apps/web-console/src/features/sop/) |
| Agent 节点执行及输出校验 | [agent-node-executor.ts](../apps/agent-cli/src/mastra/workflows/agent-node-executor.ts) |
| 图发布校验与导入预览 | [publish.ts](../packages/workflow-core/src/validation/publish.ts)、[SOP 服务目录](../apps/bff/src/sops/) |
| 单 Agent 与三 Agent 组合回归 | [agent-workbench-runtime.test.ts](../apps/agent-cli/test/smoke/agent-workbench-runtime.test.ts) |
| CLI 与模型协议回归 | [cli-mastra-runtime.test.ts](../apps/agent-cli/test/smoke/cli-mastra-runtime.test.ts)、[multi-model-runtime.test.ts](../apps/agent-cli/test/smoke/multi-model-runtime.test.ts) |

自动编排未来的业务入口应归 BFF 的 SOP 领域；生成请求与结果契约复用共享包，模型执行留在 Runtime / Mastra 边界。出现真实复杂度再拆文件，不先铺空目录。

## 7. 每轮开发的完成条件

1. 选一个明确目标，说明输入、用户可见结果和失败行为。
2. 行为变化先补能复现问题的回归，再实现；纯文档调整只检查内容和链接。
3. 执行 `pnpm build`、对应单元测试与 smoke；跨公共 Runtime 的改动扩大回归范围。
4. 涉及模型时，区分本地模拟协议测试与真实云端调用；真实调用消耗账户额度，结果记录模型和配置身份。
5. UI 变化检查正常、空态、错误和窄屏；清理本轮测试数据，保留用户配置。
6. 更新本文的阶段状态与验收勾选，汇报证据和未解决问题，等待用户验收后提交。

常用验证命令：

```bash
pnpm build
pnpm --filter agent-web-console test
pnpm --filter agent-bff test
pnpm --filter agent-cli test:models
pnpm --filter agent-cli exec vitest run test/smoke/agent-workbench-runtime.test.ts --no-cache
pnpm check:structure
pnpm check:workflow-boundaries
# 发布前或公共边界大幅变化时执行全仓回归
pnpm test
```

本文只维护当前路线。目录职责见 [架构说明](architecture.md)，启动和配置见 [README](../README.md)，开发约束以 [AGENTS.md](../AGENTS.md) 为准。
