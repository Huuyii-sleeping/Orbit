# 多 Agent 配置闭环验收

> 2026-11-27。本地模式；用户原始 Agent、模型连接和运行数据未修改。

## 验收方法

业务流程经产品 API 创建 Agent 草稿、发布固定版本、创建并发布 SOP，再执行生产版本。每个流程发布后修改第一个 Agent 的草稿职责，验证流程继续使用原发布版本。浏览器检查三个流程的独立历史与 Trace，并刷新恢复订单运行。批量场景通过 API 创建，不将其表述为全部由画布手工搭建。

真实模型为现有 `deepseek-flash` 连接。成功标准包含具体业务断言、上游结果与下游真实输入相等、版本身份正确、子运行无悬挂状态，不只检查 `status=succeeded`。

供应商 HTTP 模拟回归保留真实 Mastra、SDK、Workflow、模型解析和 Agent 执行路径；这部分验证调度和数据确定性，不代表模型业务质量。

## 真实业务：3 类 × 3 种输入 × 2 轮

| 场景 | 三种输入与预期 | 字段交接 | 修复后结果 |
| --- | --- | --- | --- |
| 翻译 → 审校 → 报告 | TR-101：120、2025、12%；TR-102：0 金额/0% 折扣；TR-103：引号、反斜杠、换行及 3/30 | `text`、布尔 `approved`、`notes` 同时传入报告 | 3/3 通过 |
| 分诊 → 处理方案 → 客服答复 | TK-201：technical/high；TK-202、TK-203：billing/normal；答复保留工单号 | `ticket.id/category/priority` 分别展开；最终同时接收 ticket 和 plan | 3/3 通过 |
| 提取订单 → 计算 → 报告 | OR-301：4×12.5=50；OR-302：0×99.9×0.9=0；OR-303：3×20×0.75=45 | 嵌套订单对象、数字数量/单价/折扣与 `total`；0 不能被丢弃 | 3/3 通过 |

初轮 9 个流程都完成业务输出，但 TR-101 的子运行投影断言失败：供应商第一次连接超时后，第二次执行成功，第一次子运行仍显示 pending。修复后上述 9 种输入全部复测通过，不抹去初轮失败证据。

| 修复后代表运行 | run ID |
| --- | --- |
| 翻译及特殊字符 | `a44d2ba4-8028-41b9-bf38-b17a5746ee2f` |
| 工单分诊 | `7c3fa17a-5187-46fd-9b8a-9654a68876db` |
| 零数量订单 | `719038cc-58f0-4607-9ad2-6dcd22259e30` |

## 真实取消和配置预检

分别在翻译流程首节点、工单流程中间节点、订单流程末节点活动时取消。三次均核对父流程、节点、Runtime 实际 child run 的 cancelled 终态，已成功上游继续保持 succeeded，后续节点取消；每次取消后再跑同一生产版本，三次均成功。

| 场景 | 取消 run ID | 后续成功 run ID |
| --- | --- | --- |
| 翻译首节点 | `3a458a3b-a0f2-4567-939b-31f03648f562` | `fe291455-bf56-4052-823b-afc7bf0f2e4a` |
| 工单中间节点 | `ea954105-0817-44fe-84c7-559c1c2486ae` | `00c893bb-e136-496c-a1b9-728f66094953` |
| 订单末节点 | `cf6ab797-edc6-43fc-82f8-b2b72b210fe3` | `62840478-d1d8-47a3-9eb5-7ce2109dfbf3` |

三种流程分别引入不存在的输出字段、失效 AgentVersion、环路，9/9 均在预检被阻断。总计 24 次真实流程运行：21 次完成、3 次按预期取消；另有 9 次预检。真实调用消耗了对应账户额度，未制造额度耗尽。

## 确定性矩阵：45 次运行/轮

[multi-agent-matrix.test.ts](../apps/agent-cli/test/smoke/multi-agent-matrix.test.ts) 包含 13 个参数化测试，独立重复 3 轮，合计 135 次流程运行。

| 场景 | 每轮运行次数 | 核对内容 |
| --- | --- | --- |
| 2、3、5 个 Agent，各 3 种输入 | 9 | 完整 JSON、Unicode、转义、长文本、嵌套对象、数组、0、false、null、空串、空数组；每站输入输出与顺序 |
| 同配置 3 批，每批 4 个并发 run | 12 | 不同任务标识和金额不串线，36 个 child run ID 唯一 |
| 首、中、末节点格式错误，各 2 次 | 6 | 具体错误码、schema diagnostics、失败子运行终态、下游未请求模型 |
| 格式失败后的重新运行 | 3 | 原配置恢复后成功，无失败状态污染 |
| 首、中、末活动节点各取消 2 次 | 6 | 父、节点、child 一致取消；上游成功保留 |
| 取消后重新运行 | 6 | 同配置恢复正常执行 |
| 首、中、末节点首次失败后自动重试 | 3 | 第一次 failed、第二次 succeeded，全部 child 有终态；节点保留 attempt=2 且清除旧错误 |

## 发现并修复

1. schema 失败没有带 child identity 的终态事件，子运行投影残留 running；重试前一次同样可能残留 pending。现在 Agent 每次尝试都输出明确 running/terminal 事件，并携带该次 child identity。
2. 成功重试仍保留旧错误，原生事件的 attempt=1 还可能覆盖产品的 attempt=2。共享投影清除成功/新尝试的旧错误，阻止同一根节点的旧尝试回退状态；容器实例继续按自身身份处理，避免跨实例误判。
3. 终态事件携带完整字段诊断，避免新增状态事件覆盖已有 schema 错误详情。

这些修复发生在现有 Mastra 路径及共享运行投影中，没有新增执行引擎。

## 复现与证据

```bash
pnpm build
pnpm --filter agent-runtime exec vitest run test/smoke/multi-agent-matrix.test.ts --no-cache --maxWorkers=1 --minWorkers=1
pnpm --filter agent-runtime exec vitest run --no-cache --maxWorkers=2 --minWorkers=1
pnpm --filter agent-bff test
pnpm --filter agent-web-console test
pnpm --filter @orbit/workflow-core test
pnpm check:structure
pnpm check:workflow-boundaries
git diff --check
```

最终验证：`pnpm build` 通过；Agent 593 项（2 workers）、BFF 106 项、Web 195 项、workflow-core 57 项通过；结构、依赖边界和差异空白检查通过。4 workers 与其他任务并行时，既有 release-window 压力用例曾触发默认 5 秒总时限；本轮没有放宽性能断言，2 workers 全量通过，实测该用例最大单批耗时约 395 ms。

去敏原始输入、输出、版本、逐项断言、运行 ID：`/tmp/orbit-multi-agent-live-results.json`。截图：`/tmp/orbit-matrix-orders.jpg`、`/tmp/orbit-matrix-triage.jpg`、`/tmp/orbit-matrix-translation.jpg`。独立三轮模拟日志：`/tmp/orbit-multi-agent-final-r1.log` 至 `r3.log`。这些为本机临时证据，不纳入版本库；隔离工作区和凭据副本在验收后删除。

验收范围为串行多 Agent、本地模式和当前 DeepSeek 账户。其他云模型、开放异构并行、条件修订流程、SaaS 隔离未因本轮测试而获得通过结论。初次验收中的列表误报及压力用例总时限问题已在下述复验解决。

## 遗留问题修复与复验

1. 列表不再使用缺少产品版本解析器的前端校验。`GET /api/sops/validations` 与发布、导入预检共用服务端校验，包含 AgentVersion、WorkflowVersion 解析及生产能力门禁；返回结果绑定草稿 revision。有效流程显示“校验通过”，真实阻断显示“待完善”，旧 revision 显示“待校验”；请求期间显示“校验中”，故障显示“校验失败”并提供刷新。静态通过不等于模型额度和工具实际可用，仍需试跑。
2. 压力测试默认 5 秒是整个用例的时限，而用例包含三批执行、慢消费者和重连回放。现在 P0/阶段 E 总时限分别为 25/45 秒，原单批 5/10 秒性能断言、并发数和成功率要求保留。高负载全量实测阶段 E 用例总耗时约 14.6 秒，最大单批 3067.4 ms；此前总时限确实可能先于有效断言触发。

复验命令：

```bash
pnpm build
pnpm --filter agent-runtime test
pnpm --filter agent-bff test
pnpm --filter agent-web-console test
pnpm --filter @orbit/workflow-core test
pnpm --filter agent-runtime exec vitest run test/smoke/mastra-only-release-window.test.ts test/smoke/multi-agent-matrix.test.ts --no-cache --maxWorkers=4 --minWorkers=1
pnpm check:structure
pnpm check:workflow-boundaries
git diff --check
```

结果：构建通过；Agent 593 项、BFF 107 项、Web 200 项、workflow-core 57 项通过，结构和边界检查通过。压力与矩阵命令另独立重复三轮，45 项用例全过（合计 315 次流程运行，其中 180 次 release-window、135 次矩阵运行）；三轮最大单批分别为 P0 178.9/172.5/180.8 ms、阶段 E 306.0/314.2/334.0 ms。

接口 smoke 覆盖有效 Agent 的真实发布与校验、失效引用的发布阻断、revision 更新和 SaaS 门禁。服务单测同时覆盖有效 Subworkflow 的列表与导入预检。Web 回归覆盖旧 revision、故障重试和离开列表后忽略迟到结果。

浏览器在独立临时数据库和模拟上游中验证两个列表状态；停掉隔离 BFF 后刷新，两个流程均明确显示“校验失败”；恢复隔离 BFF 后再次刷新，恢复正确结果。截图 `/tmp/orbit-validation-list.jpg`；日志 `/tmp/orbit-fix-{build,agent-all,bff-all,web-all,core-all}.log`，三轮日志 `/tmp/orbit-fix-pressure-r1.log` 至 `r3.log`。本次复验没有调用付费模型，隔离测试数据与服务已清理，用户原始数据未修改。

## 条件分支与异构并行（2026-11-28）

本轮开放 collect 模式的 Parallel/Merge，默认并行策略改为 collect；以独立 `parallelFailFast` 门禁保留框架不支持的“分支失败立即取消其他活动分支”策略。旧 fail-fast 草稿不会被静默改写，发布、导入预检和 Runtime 均明确阻断。父取消仍取消活动 Agent，等待分支与下游报告不再启动。

条件节点新增显式变量绑定、是/否模式与按顺序首次匹配的规则模式。默认与旧标准 true/false 形状由主表达式决定路由，修复过去恒命中第一分支的问题；旧自定义规则保持原语义。规则可增删、排序，最后的 `true` 可作兜底，无匹配明确失败。两种模式都在选中分支结束后继续公共后继；如需统一不同路径的结果，使用变量节点接收活动路径输入，再显式绑定给报告 Agent。

### 修改文件与职责

| 文件 | 本轮用途 |
| --- | --- |
| `packages/workflow-core/src/contracts/runtime.ts`、`validation/publish.ts` | 策略能力拆分、递归门禁、同实例旧 attempt 不覆盖最新状态 |
| `packages/workflow-core/src/contracts/nodes.ts`、`registry/builtins.ts`、`migration/v1.ts` | 条件模式与变量契约、旧默认形状兼容、新建 collect 默认值、数组/对象聚合的真实端口类型 |
| `apps/agent-cli/src/workflows/executors/basic.ts` | 解析绑定变量，执行主表达式或首次匹配规则 |
| `apps/agent-cli/src/mastra/workflows/parallel-steps.ts` | 合并分支执行身份，使输出继续追溯到实际 child run |
| `apps/agent-cli/src/mastra/adapters/workflow-event-mapper.ts` | 将 collect frame 内的业务失败映射为 failed，其未执行下游为 skipped，避免被 Mastra 收集步骤的 success 覆盖 |
| `apps/web-console/src/features/sop/nodes/{condition,parallel,merge}/` | 分层配置、变量选择、规则增删排序、明确失败策略及聚合说明；切换聚合形式同步端口类型 |
| `apps/agent-cli/test/fixtures/collaboration-workflows.ts`、`test/smoke/collaboration-agent-acceptance.test.ts` | 真实 Mastra/SDK 路径的协作验收；只模拟供应商 HTTP |
| BFF smoke、共享契约与 Web 测试 | collect 可发布、fail-fast 被阻断、默认判断、重试实例隔离与配置界面回归 |

### 20 项协作用例，28 次运行/轮

| 场景 | 用例数 | 核对内容 |
| --- | --- | --- |
| 三个不同 Agent，最大并发 1/2/3 | 3 | 实测供应商请求重叠峰值等于配置；汇总后第四个 Agent 才执行 |
| 单分支 schema 错误 | 1 | 其他分支完成；汇总含错误码；原失败节点和 child 保留 failed，父流程可成功完成 collect |
| 审校为真/为假 | 2 | 只执行所选路径，未选 Agent 不调用模型，公共报告正常执行 |
| 并行父取消 | 1 | 两个活动 child 的实际 Runtime 状态均 cancelled；第三分支和报告无请求 |
| ordered / by-branch 生产版本 | 2 | 分支完成顺序变化不影响确定顺序；数组/对象结果、版本身份与游标回放正确 |
| 三份并行 SOP 同时运行 | 1 | 任务输入与分支输出不串线，12 个 child ID 唯一 |
| 两条条件路径失败、恢复、取消及重跑 | 2 | 每条路径 4 次运行，失败/取消不污染后续 run，另一条路径不被启动 |
| 三路分诊（0、50、200） | 3 | 首次匹配、兜底、不同长度路径重汇合 |
| 并行之后按结果判断是否补偿 | 2 | 完整结果直接报告；部分失败先调用补偿 Agent 再报告 |
| 并行 Agent 自动重试 | 1 | 首次 child failed、第二次 succeeded；节点显示 attempt=2，旧错误清除 |
| 条件分支内部包含并行 | 2 | true 启动三个分析 Agent；false 整段并行跳过、只调用报告 |

上述 20 项加上原矩阵 13 项，独立重复三轮，99 项用例全过，合计 219 次流程运行（协作 84、原矩阵 135）。没有用单纯状态断言代替内容校验：测试检查实际请求、输入/输出结构、活动峰值、child 身份、未选路径无调用、错误及事件重放。

### 完整服务与浏览器

使用独立临时工作区启动实际 Agent Service 和 BFF，通过产品 API 创建 4 个 Agent、发布版本、创建并发布并行与条件 SOP。仅模型供应商使用本地 HTTP 端点，没有复制用户凭据或修改原有业务数据。并行一次、条件 true/false 各一次均成功：

| 路径 | run ID |
| --- | --- |
| 三 Agent 并行汇总 | `ed582f81-8715-4ce0-815b-9000827df7a1` |
| 条件 true 跳过修订 | `830cc645-4415-4949-9851-5a6a0837b0af` |
| 条件 false 执行修订 | `25b81af3-d703-407c-beec-beb37ed80124` |

退出并重新启动完整服务进程后，三条运行及其 4/2/3 个 child 均能恢复读取，模型端请求数为 0。这里验证的是已完成运行的查询恢复，不将它表述为活动并行分支的跨进程续跑。

浏览器验证列表通过校验、是/否与多路模式切换、规则新增删除、变量引用、collect 策略及 fail-fast 禁用提示，以及两个条件路径和并行汇总历史。画布中的测试数据通过 API 构建，不表述为全程手工连线。截图 `/tmp/orbit-c-condition-run.jpg`、`/tmp/orbit-c-parallel-run.jpg`；服务日志 `/tmp/orbit-c-browser.log`、`/tmp/orbit-c-browser-restart.log`。隔离服务、工作区与临时脚本已清理。

### 最终验证

```bash
pnpm build
pnpm --filter agent-runtime test
pnpm --filter agent-bff test
pnpm --filter agent-web-console test
pnpm --filter @orbit/workflow-core test
pnpm --filter @orbit/runtime-contracts test
pnpm --filter agent-runtime exec vitest run test/smoke/collaboration-agent-acceptance.test.ts test/smoke/multi-agent-matrix.test.ts --no-cache --maxWorkers=2 --minWorkers=1
pnpm check:structure
pnpm check:workflow-boundaries
git diff --check
```

构建通过；Agent 616 项、BFF 108 项、Web 202 项、workflow-core 62 项、runtime-contracts 5 项通过。最终日志 `/tmp/orbit-c-final-{build,agent,bff,web}.log`、`/tmp/orbit-c-core-final.log`、`/tmp/orbit-c-contracts-all.log`；独立三轮日志 `/tmp/orbit-c-final-r1.log` 至 `r3.log`。

边界：本轮新增协作使用本地模拟供应商，未新增付费云调用，不代表真实模型对审校或分析任务的质量已验收。fail-fast、活动并行的跨进程恢复、SaaS 业务开放不在本轮通过结论内。普通错误处理与已完成历史查询已验证，人工审批与并行的组合仍需专项证据。

## 提交前交叉 QA（2026-11-28）

在原 20 项协作和 13 项确定性矩阵之外，增加 `collaboration-edge-cases.test.ts` 的 11 项边界用例：Iteration 内串行/并发重复并行、Loop 连续重复并行、分支内部条件直接汇合或修订后汇合、全部分支失败、分支超时、条件无匹配/缺失字段/语法错误，以及部分分支完成时父节点仍在执行。供应商仍使用本地 HTTP，保留真实 Mastra、SDK、Agent 和 Workflow 调用路径。

### 发现与修复

| 问题 | 真实表现 | 修复与回归 |
| --- | --- | --- |
| 嵌套并行身份冲突 | 两个迭代元素本应创建 8 个 child，却只留下 5 个，可能复用上一项结果 | 分支身份包含父实例、执行路径、迭代/循环坐标；恢复同一上下文时仍稳定。串行/并发两种外层配置均检查 8 个独立 child 与实际输入 |
| 并行分支内条件直接连接父 Merge 时出口丢失 | 选中直接汇合路径时失败，走修订路径却成功 | 共享 IR 以可选 `exitEdges` 保留边界连线，内部拓扑保持独立；Mastra 分支编译识别直达汇合，聚合输出按实际选中的路径取值 |
| 显式 `value=null` 被连线输入覆盖 | 本应命中 `value === null`，实际走 false | 表达式上下文按字段是否存在取值，保留显式 null，不用空值合并代替存在性判断 |
| 并行父节点过早成功及内部帧进入产品输出 | 首个分支完成时父并行节点显示成功，其他分支尚在运行；内部调度描述符也被当成输出 | 分支进度仅更新 nodeInstances，父节点等待容器完成；过滤 parallel prepare/dispatcher/foreach 的内部开始与结果事件。通过可控慢分支验证活动期间父节点 running、聚合输出未提前产生 |

上述修复均有先失败、后通过的回归证据。失败日志保留于 `/tmp/orbit-qa-{identity,branch-condition,null,progress,running}-red.log` 等本机临时文件，不纳入提交。部分文件名另带阶段后缀，以实际 `/tmp/orbit-qa-*` 日志为准。

### 浏览器和完整服务栈

在独立测试工作区运行实际 Agent Service、BFF 与 Web，产品 API 创建并发布“并行分支内条件与汇总”。两个生产输入分别验证直接汇合和修订后汇合；随后在浏览器将草稿主表达式改为 `false`、保存并试跑。相同 approved=true 输入在草稿中执行修订，重新运行原 v1 时仍跳过修订，证明发布版本不受草稿变化影响。

| 运行 | run ID | 结果 |
| --- | --- | --- |
| 生产 true | `94a30358-6bd8-45b6-b02d-6842fe7004f5` | 修订 skipped，直接汇总 |
| 生产 false | `b1e25d6d-ccb7-4d48-9792-4f7ca09276c7` | 修订 succeeded，再汇总 |
| 修改后草稿 true | `9ac8b603-3bb9-4531-81fd-93216143ecc6` | 主表达式 false，执行修订 |
| 原 v1 重跑 true | `23ecc93c-f84d-4696-b136-9d3354859858` | 仍按原表达式执行，修订 skipped |

四次均成功，API 与浏览器 Trace 结果一致。去敏证据 `/tmp/orbit-qa-browser-results.json`、`/tmp/orbit-qa-published-isolation.jpg`；隔离进程、工作区和临时脚本已清理，用户原始数据和凭据未改动。

### 最终结果与复现

```bash
pnpm build
pnpm test
pnpm --filter agent-runtime exec vitest run test/smoke/collaboration-agent-acceptance.test.ts test/smoke/collaboration-edge-cases.test.ts test/smoke/multi-agent-matrix.test.ts --no-cache --maxWorkers=2 --minWorkers=1
pnpm check:structure
pnpm check:workflow-boundaries
git diff --check
```

全仓构建通过。`pnpm test` 共 1,028 项：Agent 629、BFF 108、Web 202、workflow-core 63、runtime-contracts 5、service-auth 10、Skill Registry 11，全部通过。交叉命令独立重复三轮，每轮 44 项，全过；合计 252 次流程运行（原协作 84、边界 33、原矩阵 135）。日志 `/tmp/orbit-qa-final-build.log`、`/tmp/orbit-qa-verified-all.log`、`/tmp/orbit-qa-verified-r1.log` 至 `r3.log`。

初次全仓验收时新增双层 foreach 用例超过测试 fixture 的 10 秒等待时限；另一次与构建、全仓测试同时施压时，本地供应商端点出现过 `ECONNRESET`。测试端点原默认空闲连接回收为 5 秒，现保留连接 60 秒，清理仍关闭全部连接；嵌套用例独立等待上限 30 秒、总时限 40 秒。未修改生产重试/降级策略，也没有放宽既有 release-window 的单批性能门槛、请求数和业务正确性断言。

双层原生 foreach 的额外耗时仍需优化：三轮独立实测约 4.57–4.59 秒，全仓测试同机负载下约 9.18 秒；该结果不构成性能改善承诺。普通顶层并行、串行及失败/取消语义已通过本轮验收。fail-fast、活动分支跨进程续跑和云模型业务质量的原有验收边界继续保留。


## 前端运行展示修复（2026-11-29）

本轮处理运行展示 CR 的五个问题：发布版与草稿混用、并行父节点提前显示成功、循环实例与重试 Trace 混用、选节点清空输入、浅色主题结果对比度不足。

- BFF 在启动时保存不可替换的流程定义，SQLite 迁移至 v8；查询、事件和取消更新不会覆盖定义。新增 `GET /api/workflow-runs/:id/definition`，旧生产记录可从固定版本还原，缺少快照的旧草稿记录明确提示并禁用重跑。
- 发布版输入与只读预览读取所选完整版本；历史重跑沿用启动定义。编辑草稿单独保留，预览内禁止删除、拖动、连线与编辑快捷键。
- 画布消费共享运行快照，分支实例完成不会覆盖父容器的活动状态。控制台与画布上下分区，支持只读预览定位和容器导航。
- Trace 以节点、实例和 attempt 区分，输入、输出、错误、日志和 child 固定版本分别匹配。Agent 的 input 事件先于 running 事件时，按 child identity 归属正确尝试。
- 输入按流程、模式、版本和契约保存，切换节点与刷新目录不重置，历史选择恢复原输入。结果和状态使用工作台主题变量。

验证包括 Web 运行领域回归（17 项）、BFF 定义持久化/重建与 API smoke。全仓构建通过；最终全仓测试 1,036 项通过（Agent 629、BFF 109、Web 209、workflow-core 63、runtime-contracts 5、service-auth 10、Skill Registry 11）。浏览器使用正式 `SopCanvasShell`、运行控制台和只读画布，配隔离的 API/SSE 夹具：验证 v1/v2 的条件及输入切换、切回保留输入、选择节点与 Backspace 不修改快照、历史失败/成功实例切换、返回草稿仍保留原条件，以及 785px 窄屏和深浅主题。浏览器控制台无 error。临时夹具和服务已清理，未调用付费模型，未改用户数据。

```bash
pnpm build
pnpm test
pnpm --filter agent-web-console test src/features/sop/runs
pnpm --filter agent-bff test
pnpm check:structure
pnpm check:workflow-boundaries
git diff --check
```

本机截图 `/tmp/orbit-run-preview-light.jpg`、`/tmp/orbit-run-preview-dark.jpg` 仅用于验证，不提交。旧草稿运行缺少的历史定义不能事后可靠重建，这是兼容边界，不以当前草稿代替。


## 阶段 C：Mastra 结构化输出（2026-11-29）

### 产品与执行边界

Agent 高级输出配置可以选择 `outputMode=prompt`（缺省兼容模式）或 `native`（界面名为 Mastra 结构化输出）。发布和草稿试跑固定该设置；已发布的 prompt 版本不追加字段，保留原有内容哈希语义。Runtime command 仅在显式结构化模式携带 Schema，Mastra resolver 使用框架的 `structuredOutput`、`toStandardSchema`，从最终 `object` 序列化产品结果，不新建协议 Adapter 或额外整理 Agent。SOP Agent executor 继续执行发布版本的输出校验。

不同协议的实际请求并不相同：测试端点观察到 OpenAI 兼容的 `response_format.json_schema`、OpenAI Responses 的 `text.format`、Google 的 `generationConfig.responseSchema`；本轮 Anthropic 测试模型通过 SDK 的受约束 `json` 工具输出，DeepSeek 使用 `json_object` 模式。后二者不能等同于模型端严格 Schema 校验。框架内部 json 工具不出现在产品业务工具日志中。供应商拒绝格式或最终缺失 object 时明确失败；不自动改成 prompt 或补发格式修复请求。Workflow 节点原有的失败重试依然生效，每次使用独立 child identity。

### 回归证据

| 范围 | 覆盖 |
| --- | --- |
| 9 项协议与 Agent smoke | 5 种协议各做 generate / stream；工具循环两种调用方式；400 格式拒绝仅 1 次请求；无效 schema 失败；取消与后续恢复；同 Agent 交替模式不污染 |
| 5 项结构化协作 smoke | 三 Agent 串行结构化交接（含 0 / false / 空数组）；条件 true / false；collect 混合模式部分失败与错误汇总；失败重试不同 child；并行取消后再次运行 |
| 配置 / 版本 / Web 回归 | 旧配置默认、非法模式拒绝；版本哈希区分策略；BFF 试跑与版本持久化；保存/读取不丢策略；UI 选择及提示；重试原始响应不跨 child 拼接、重放不重复 |
| 完整服务栈与浏览器 | 隔离 Web/BFF/Agent + 本地供应商端点；草稿改为 prompt 后 v1 仍显示并执行 native；合法结果成功，错误字段失败后可再次成功；刷新保留配置；785px 窄屏可操作，无横向溢出；深浅主题可读，控制台无 error |

浏览器验收仅调用本地模型模拟端点，测试数据与凭据存放独立临时目录，未修改用户原始数据。额外修复独立试跑将多次失败尝试的 delta 拼在一起的问题：以新 child 的 input 事件重置当前响应，忽略前次 child 的迟到输出并按事件 ID 去重。截图 `/tmp/orbit-c-output-success.jpg`、`/tmp/orbit-c-output-failure.jpg`、`/tmp/orbit-c-output-config-785.jpg`，去敏运行身份 `/tmp/orbit-c-output-browser-evidence.json`，均不纳入提交。隔离服务和工作区已清理。

```bash
pnpm build
pnpm test
pnpm --filter agent-runtime exec vitest run test/smoke/structured-output-runtime.test.ts test/smoke/structured-output-collaboration.test.ts test/smoke/multi-agent-matrix.test.ts test/smoke/collaboration-agent-acceptance.test.ts test/smoke/collaboration-edge-cases.test.ts --no-cache --maxWorkers=2 --minWorkers=1
pnpm check:structure
pnpm check:workflow-boundaries
git diff --check
```

最终全仓构建通过，全仓 1,057 项通过：Agent 644、BFF 110、Web 212、workflow-core 65、runtime-contracts 5、service-auth 10、Skill Registry 11。独立交叉 58 项全部通过。日志 `/tmp/orbit-c-output-build-final.log`、`/tmp/orbit-c-output-final-all.log`、`/tmp/orbit-c-output-cross.log`。初始红测证明原路径未下发格式、结构化无效结果不能按配置阻止；框架差异实测后修正 Anthropic fixture 以回应真实请求中的 json 工具，没有自建供应商转换。

本轮完成结构化输出策略的本地协议与产品链路验证；不代表任意云端模型的格式能力和业务质量已通过。token 汇总观测、fail-fast、活动分支跨进程恢复和 SaaS 业务开放仍未在此轮完成。


## 阶段 C：真实 DeepSeek 验收（2026-11-29）

按用户要求实际调用当前账户的 `deepseek-flash`。服务端配置从现有有效连接只读复制至隔离临时目录，启动真实 BFF / Agent / Mastra，通过产品 API 创建 Agent 草稿、固定版本、发布 SOP 并执行；凭据不写入报告或版本库。用户现有连接、Agent、工作流及运行记录未修改。

### 首要发现：连接格式决定结构化输出能力

现有连接为 `provider=openai-compatible`，地址 `https://api.deepseek.com`。其默认 prompt 兼容模式实测通过（run `a3313903-6eab-4ece-96e2-3ea707ec485c`，约 3.29 秒）。显式使用 Mastra 结构化输出时，通用兼容 SDK 下发 `json_schema`，上游明确拒绝：`This response_format type is unavailable now`（代表 run `3e6a5295-5423-4c3c-a22c-f2e029915f77`）。这是格式能力问题，不能据此判定余额不足，也不能标记该连接的结构化模式通过。

在隔离环境显式新建 `provider=deepseek`、相同模型与密钥的连接后，Mastra 内置 DeepSeek SDK 使用 JSON 模式；单 Agent 结构化探针通过（run `4defaddb-69bf-4abd-ae98-a5a6adba08a4`）。没有修改原连接，没有静默切换或自动降级。以下结构化协作均使用这个显式原生连接。

### 业务验收结果

| 场景 | 结果与检查 | run ID / 实测等待 |
| --- | --- | --- |
| 独立翻译 | 保留 Orbit、120、2025、12%，仅按翻译职责输出 | `cccbd0d0-65f0-4bd9-a94a-a2f213d5408a` / 约 1.65 秒 |
| 发布版三 Agent 串行 | 翻译 → 审校 → 报告；审校 approved=true、issues=[]；报告保留正确数字，3 个独立 child 成功 | `87c9ed40-0210-473d-8991-edbf9a822b78` / 约 13.18 秒 |
| 条件通过 | 正确译文命中 true，修订节点 skipped，只执行审校和报告 | `379c17b9-5dc5-49c6-9f2c-13ca3ac33a80` / 约 1.65 秒 |
| 条件不通过 | 120 故意译为 12，模型指出数字错误，命中 false 并运行修订；最终报告为 120 | `1b16a258-1ea8-4856-9edd-d2d7febd07e5` / 约 4.58 秒 |
| 异构并行 | 数字、术语、遗漏 3 个 Agent 同时执行后汇总；报告包含全部 3 个分支，并指出 120→12、错误率下降 12% 被遗漏 | `43a5e4e0-8456-4008-9338-e4e626137ca8` / 约 9.24 秒 |

并行节点记录显示三分支在相邻 1ms 内进入 running，运行时间区间重叠；父容器等待分支结束后完成，汇总报告随后结束。耗时为测试端从启动响应至终态的观察值，不能作为稳定性能承诺。

第一次串行测试草稿引用未声明的嵌套输入字段，发布门禁以 `variable.unavailable` 拦截；修正为整个 payload 的合法引用后发布通过。另一次测试驱动的本地查询发生 `fetch failed`，该轮串行未计入通过结论；驱动改为查询连接隔离及只读查询重试后，使用新 run 完整复验，未修改生产模型重试或超时策略。

**当轮剩余问题（后续已补齐入口，见下文复验）：** 当时模型配置 UI 只列 OpenAI 兼容 / Anthropic / Google，缺少显式 DeepSeek 原生选项。隔离 API 创建的原生连接成功不代表用户原连接已切换。未新增其他供应商云调用，未故意制造余额不足，真实并行取消、重启恢复和 token 汇总不在该轮通过范围。

去敏原始输入、输出、固定身份、节点与 child 状态见 `/tmp/orbit-stage-c-real-acceptance.json`；测试隔离目录、凭据副本、临时脚本和服务已清理。此次主要为验收及文档更新，沿用上一轮构建、单测、协议矩阵的通过结果，不用本轮云调用代替它们。

### Mastra 供应商目录与模型配置

- 模型表单改为服务端提供接入方式目录，来源是当前 Mastra 内置注册表；名称和 ID 均可搜索，「其他服务 · OpenAI 兼容」固定最后，新建不预选兼容接口。
- 当前框架目录包含 157 个条目，另有通用兼容选项。Netlify 依赖未装配的专用 Gateway，显示但禁选；账户地址含占位符的供应商要求填写完整地址。目录支持不等于模型支持工具或严格 Schema。
- Agent HTTP smoke 覆盖完整公开目录、账户地址校验、原生 DeepSeek 默认地址、加密凭据保留、编辑后重启读取及旧修订仍使用原接入方式。
- 本地协议 smoke 使用真实 Mastra SDK 验证已保存连接的 OpenAI Responses、Anthropic、Google、DeepSeek、Kimi Coding 和通用 OpenAI Chat 请求路径，不调用云模型。
- Web 回归覆盖动态选项、搜索、无匹配、兼容选项顺序、未知旧值保留、加载失败重试、迟到请求隔离、原生地址留空、必填地址校验和编辑密钥不回显。BFF 回归覆盖目录代理和上游失败传播。
- 实际浏览器验收通过：搜索 DeepSeek、原生地址留空保存、编辑密钥保留、通用兼容地址必填与取消编辑；使用独立临时目录和虚构密钥，未修改用户连接或调用云模型。
- 验证：`pnpm build`、`pnpm test`（1081 项）、`pnpm check:workflow-boundaries`、`pnpm check:structure` 全部通过。

### 接入方式调整后的真实复验（2026-11-29）

使用用户现有 `deepseek-flash` 凭据，启动隔离 BFF 和 Agent 服务，经产品 API 创建连接、编辑新修订、创建 Agent、发布版本、发布 SOP 并实际调用 DeepSeek。未使用模型 HTTP 模拟器。新修订显式选择 `deepseek`，API 地址留空、API Key 留空沿用已有密钥；旧 AgentVersion 继续引用兼容接入的旧修订。

| 场景 | 业务验收 | run ID | 实测等待 |
| --- | --- | --- | --- |
| 原连接旧版本：兼容模式翻译 | 连接编辑之后，旧版本仍用原连接的 prompt 模式翻译；保留 Orbit、120、2025、12% | `e933fee0-9f0d-4f4b-be02-1d62040c6490` | 2.04 秒 |
| 原生 DeepSeek：草稿结构化翻译 | 已保存草稿采用原生 DeepSeek + native 输出；译文保留全部关键事实 | `e5c777ea-52bd-4fc2-bbcb-8e24ec9716e2` | 1.03 秒 |
| 三 Agent 串行：原生 + 兼容混合 | 翻译、审校使用原生连接，报告使用旧兼容连接；3 个 child 成功，下游真实输入等于上游输出 | `42d02918-1d1a-4b4f-9363-35608d1e1868` | 2.57 秒 |
| 条件分支：true | 正确译文 approved=true；修订节点 skipped，只执行 2 个 child | `8cc33180-b1f4-48b8-8c07-c67c92920662` | 2.06 秒 |
| 条件分支：false | 故意将 120 译为 12 并遗漏 12%；审校拒绝，执行修订，最终恢复全部事实 | `d87985ea-7b1f-42f0-9108-38e8122c6e91` | 4.14 秒 |
| 三个异构 Agent 并行汇总 | 数字、术语、遗漏 3 个不同 Agent 同时执行；汇总包含全部 focus 和两处具体错误 | `d6413808-8bb5-4716-97e2-819e034b938f` | 8.32 秒 |
| 原生 DeepSeek：真实只读工具调用 | 真实 read_file 成功读取隔离文件；返回随机标记与文件内容完全相同 | `020b07a4-6e64-489d-a765-a84f0d16dd05` | 3.64 秒 |
| 兼容连接不支持原生 Schema：明确失败且不降级 | 上游拒绝 response_format，流程明确 failed；仅 1 个节点 attempt 和 1 个 failed child，没有转成兼容成功 | `80afb3ca-8f50-48d0-b399-038d9c3f9204` | 1.56 秒 |

8/8 场景符合预期：7 个业务成功场景，1 个预期拒绝场景。并行分支共同运行区间为 1601ms；3 个分支全部完成后才执行报告。耗时为测试客户端的观察值，不是性能承诺。全部 child 均进入终态，发布版运行的 definition 可读取且节点身份与发布快照一致。

本轮结论：新原生接入入口对应的配置路径可真实完成结构化输出、工具调用和协作；通用兼容入口不保证同一模型支持原生 Schema。用户原有连接内容与加密密钥文件的哈希保持不变，未自动替换其接入方式。只有 DeepSeek 有有效凭据，其他供应商本轮仍只有本地真实 SDK / 模拟端点证据，不能标记为云端通过。

去敏输入、输出、版本身份、child 状态、工具执行结果见 `/tmp/orbit-live-provider-20261129.json`。测试脚本、隔离凭据副本、数据库、临时文件和服务清理；本轮仅补验收记录，没有变更运行代码，沿用上一轮构建与 1081 项回归结果。

## 手动 SOP 复杂真实验收与收尾（2026-11-30）

**结论：本地单用户模式的手动 SOP 核心闭环完成验收，可收尾。** 本轮采用真实 BFF、Agent Service、Mastra、SQLite/LibSQL 和当前 DeepSeek `deepseek-flash` 云账户；通过产品 API 创建、发布和运行，不模拟模型响应。成功标准包含精确数据和生命周期断言，不只检查父 run 成功。

### 复杂场景最终结果

所有输入均为测试数据，特别包含 `0`、`false`、空数组、中文及两条不同的记录。以下结果为修复后的最终通过记录；先前失败证据保留在去敏汇总中。

| 场景 | 验收断言 | 最终 run ID |
| --- | --- | --- |
| Iteration 嵌套异构并行，外层并发 1 | 两条输入分别执行两个异构分析 Agent 与汇总；6 个 child 独立成功，内容精确一致 | `1fdf4756-c4a2-42cb-8e52-8d68aa5504e2` |
| Iteration 嵌套异构并行，外层并发 2 | 外层两条记录并发、内层异构并行；相同节点 ID 不串线，6 个 child 独立成功 | `bb0a62e9-64a3-4b1b-be6d-47018bb44258` |
| Loop 重复 Agent 节点，连续两轮不串线 | 同一 Agent 节点循环两轮；两个 child 与两个实例身份不同，均成功，保留 0/false/[] | `da67fae6-be71-4d25-bbdc-ee844c32771f` |
| 并行分支内含条件和修订 approved=true | 并行分支直接汇合，修订 skipped，最终计数 2 成功/0 失败 | `def53aeb-46b0-4e91-8138-1fa32fb4bcb0` |
| 并行分支内含条件和修订 approved=false | 并行分支执行修订再汇合；4 个 child 成功，分支结果完整 | `099dcbef-8524-4901-aa6d-e43b885fe169` |
| collect：一个云端分支失败，另外两个成功后仍准确汇总 | 一分支由云端拒绝结构化格式，另两分支成功；汇总准确返回 2 成功/1 失败及原错误 | `2493dc90-4edd-4c16-b578-14503e3ed0b9` |
| collect：一个真实模型分支超时，child 取消而其他分支继续 | 100ms 节点期限触发超时，实际 child cancelled；其他分支与报告成功，汇总 1 成功/1 失败 | `1616fed9-e9ac-4555-81ea-b98c6f952252` |
| 固定 Subworkflow：发布后修改子草稿，父流程仍执行固定版本 | 发布父流程后修改子流程草稿；仍运行固定子版本，Agent child 与逻辑 workflow child 均成功 | `4842ccb5-f7cd-4838-be5b-746f37e3be51` |
| 真实活动并行取消：父子收敛且未执行报告，之后可再次运行 | 3 个云模型 child 活动时取消父流程，全部 cancelled、无报告调用；随后新 run 成功 | `4bb579db-1734-44a9-923a-8a3bd4c5ad18` / `f42e1d2c-b94b-472e-8cb9-2a2ee60f918e` |
| 真实并行完成后人工审批：强制重启 Agent 和 BFF，再恢复且不重放 | 并行前置完成后 waiting，SIGKILL Agent 并重启 BFF；恢复相同 interrupt，既有 child 快照完全相同，报告成功；相同决定幂等，冲突决定 409 | `6b3b4ede-6dfe-4c59-b7a2-83ec27dd9f0d` |
| 人工拒绝不调用批准后的 Agent | 拒绝后走 rejected 路由，批准后的报告 skipped，不产生对应 Agent child | `aed0eae4-30ca-4e77-a19a-6f36f9207b5a` |

### 实测暴露并修复的问题

| 缺陷 | 根因和修复 | 回归 |
| --- | --- | --- |
| Loop 已成功但旧 child 显示 running，两轮 Trace 混在一起 | 开始事件沿用上轮 frame 中的 child identity，循环实例又缺少轮次坐标；开始时不读取旧节点身份，每轮生成包含父容器坐标与轮次的实例 | `nested-agent-lifecycle.test.ts`；真实 Loop 复跑 |
| Subworkflow 逻辑 child 没有结束 | prepare 被误记为成功，内部 start/end 事件又更新容器 child；合并回父 frame 时保留逻辑 child identity，仅所属父节点更新该 child 生命周期 | 同上；workflow-core 事件投影单测；真实固定子版本复跑 |
| 人工审批能保存却无法生产发布 | BFF 未提供审批策略解析；新增共享 `local-manual` 标识、仅认可本地人工确认，未知策略仍阻断；界面改为明确选项，旧策略不自动改写 | BFF 发布/预检测试，Web Inspector 测试；真实发布、批准与拒绝 |
| 重启后审批恢复映射丢失 | Agent 与 Workflow 两个仓库实例缓存并覆盖同一 JSON；按文件共享进程内写队列，持久化读获取最新文件，用唯一临时文件和 rename 原子替换，移除先删目标及吞读错行为 | 两仓库并发交替写入后重建保留 6 条映射；真实 SIGKILL + 双服务重启恢复 |
| 循环 Trace 多余控制实例悬挂 | 框架内部 prepare/guard 等被投影为业务实例；过滤 Loop 内部控制步骤，保留业务节点每轮实例 | lifecycle smoke 加强断言；真实新 run `c6eec254-fd83-4582-833c-9986b1e5fb81` 与浏览器 Trace 全成功 |

全仓第一次高并发回归还暴露一个测试时序问题：审批期限仅 35ms，负载下第一次查询就已过期。改为固定业务时钟、显式推进过期时间，真实超时判断与 SSE 终态断言不变，不扩大生产期限。

### 边界与交付

- 云模型本轮只有 DeepSeek 凭据；不据此声称其他供应商云端通过。
- 重启恢复实测针对已经到达持久化人工审批暂停点的运行。模型请求或并行分支正在执行时崩溃后的自动续跑、恰好一次外部副作用不在本轮完成承诺中。共享 JSON 写队列保证单进程不同仓库实例一致；多进程共同写同一运行目录仍不支持。
- collect 可收集业务失败继续下游，不会把分支错误改成成功；并行 fail-fast 仍按原门禁关闭。SaaS 多租户业务开放、组织多人审批与 token 聚合为后续范围。
- 浏览器复查循环两轮历史 Trace，仅业务实例显示成功；审批配置显示「本地人工确认」。前端验收复用真实运行历史，没有再发模型请求。
- 去敏汇总 `/tmp/orbit-sop-complex-closeout-20261130.json`，含初次缺陷和各轮最终记录；Loop 页面最终证据 `/tmp/orbit-complex-loop-ui-final.json`。凭据不写报告，原连接及本机加密密钥文件哈希未变。测试脚本、隔离凭据、数据库和服务在收尾时清理。

最终验证通过：`pnpm build`；`pnpm test` 共 **1087** 项（Agent 655、BFF 112、Web 228、workflow-core 66、runtime-contracts 5、service-auth 10、Registry 11）；`pnpm check:workflow-boundaries`、`pnpm check:structure`、`git diff --check`。日志 `/tmp/orbit-sop-closeout-build.log`、`/tmp/orbit-sop-closeout-tests.log`；循环内部控制过滤之后的 49 项专项交叉回归也通过。用户验收后进行本地提交，不执行推送。
