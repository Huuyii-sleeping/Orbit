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
pnpm --filter agent-cli exec vitest run test/smoke/multi-agent-matrix.test.ts --no-cache --maxWorkers=1 --minWorkers=1
pnpm --filter agent-cli exec vitest run --no-cache --maxWorkers=2 --minWorkers=1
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
pnpm --filter agent-cli test
pnpm --filter agent-bff test
pnpm --filter agent-web-console test
pnpm --filter @orbit/workflow-core test
pnpm --filter agent-cli exec vitest run test/smoke/mastra-only-release-window.test.ts test/smoke/multi-agent-matrix.test.ts --no-cache --maxWorkers=4 --minWorkers=1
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
pnpm --filter agent-cli test
pnpm --filter agent-bff test
pnpm --filter agent-web-console test
pnpm --filter @orbit/workflow-core test
pnpm --filter @orbit/runtime-contracts test
pnpm --filter agent-cli exec vitest run test/smoke/collaboration-agent-acceptance.test.ts test/smoke/multi-agent-matrix.test.ts --no-cache --maxWorkers=2 --minWorkers=1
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
pnpm --filter agent-cli exec vitest run test/smoke/collaboration-agent-acceptance.test.ts test/smoke/collaboration-edge-cases.test.ts test/smoke/multi-agent-matrix.test.ts --no-cache --maxWorkers=2 --minWorkers=1
pnpm check:structure
pnpm check:workflow-boundaries
git diff --check
```

全仓构建通过。`pnpm test` 共 1,028 项：Agent 629、BFF 108、Web 202、workflow-core 63、runtime-contracts 5、service-auth 10、Skill Registry 11，全部通过。交叉命令独立重复三轮，每轮 44 项，全过；合计 252 次流程运行（原协作 84、边界 33、原矩阵 135）。日志 `/tmp/orbit-qa-final-build.log`、`/tmp/orbit-qa-verified-all.log`、`/tmp/orbit-qa-verified-r1.log` 至 `r3.log`。

初次全仓验收时新增双层 foreach 用例超过测试 fixture 的 10 秒等待时限；另一次与构建、全仓测试同时施压时，本地供应商端点出现过 `ECONNRESET`。测试端点原默认空闲连接回收为 5 秒，现保留连接 60 秒，清理仍关闭全部连接；嵌套用例独立等待上限 30 秒、总时限 40 秒。未修改生产重试/降级策略，也没有放宽既有 release-window 的单批性能门槛、请求数和业务正确性断言。

双层原生 foreach 的额外耗时仍需优化：三轮独立实测约 4.57–4.59 秒，全仓测试同机负载下约 9.18 秒；该结果不构成性能改善承诺。普通顶层并行、串行及失败/取消语义已通过本轮验收。fail-fast、活动分支跨进程续跑和云模型业务质量的原有验收边界继续保留。
