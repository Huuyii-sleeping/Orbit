# 配置助手的 Memory / Context

本次合并提供本地单 Agent 配置助手的后端基础，以及有预算的设计上下文。远端此前没有 D1 后端，因此同时纳入搭建 Session、受控方案工具和显式保存卡片的接口；前端重构、独立 CLI 和旧 SOP 自动生成不在本次范围内。SaaS 不开放此接口。

## 数据与调用链

```text
完整搭建会话（BFF 事务存储，保留原文、方案和操作记录）
  ├─ 当前权威方案 + 内置 agent-authoring Skill
  ├─ 设计摘要（覆盖位置、修订、原文来源）
  └─ 尚未覆盖的完整回合
        ↓ Runtime 按预算选择，必要时先归纳旧回合
      系统规则和当前方案 → 历史摘要 → 近期原文 → 本轮需求
        ↓ Mastra 工具循环，逐步检查预算
      候选方案 + 候选记忆 + 上下文选择记录
        ↓ BFF 校验修订、连续覆盖与来源
      同一事务保存记忆、方案和完整新回合
```

历史摘要以低信任的 assistant 资料注入，不获得系统权限。当前方案优先于历史里的旧方案。模型只有读取目录、读取方案、更新方案三个工具；不会自动创建、发布或运行卡片，也不能授权工具、修改输出 Schema 或设置密钥。用户显式调用 apply 后才写入 Agent 草稿，复用现有 Agent 仓库和乐观修订检查。

摘要模型与规划模型相同，禁用工具和 Memory，只生成受限 JSON。确认要点必须逐字引用用户消息，待解问题必须逐字引用助手消息，BFF 再检查来源属于当前会话。引用校验不等于语义上证明用户已确认，仍需人工检查方案；摘要可能遗漏细节，完整原文始终保留。

## 选择策略

- `AGENT_BUILDER_CONTEXT_TOKENS` 默认 16000，可设为 8192–128000 的整数，必须不大于实际模型容量。当前不会自动探测模型窗口。
- 用 tokenx 1.3.0 估算并增加 20% 余量和消息开销，不是供应商精确 token 计数。
- 默认预留输出 4000、工具循环 4000 token，初始输入预算 8000；实际预留随窗口变化，单项最多 4096。
- 不足 8 个待处理回合时优先保留原文；达到阈值后目标保留最近 4 个完整回合。很短的确认对话可保留到 32 个回合，仍受总预算约束。
- 旧回合先分批归纳，再移出模型窗口。摘要仍放不下时继续归纳更早的近期回合；无法缩减则报错，不静默丢弃。
- 摘要正文最多 2200 字符；确认要点和待解问题分别最多 8 项，每项最多 180 字符并带来源消息 ID。
- 每轮记录消息 ID、摘要覆盖位置、修订、估算用量、预留和摘要次数，保存在 Session 与助手消息中。
- 每个工具步骤检查实际消息和输出预留。目录结果过大时中止；失败、取消、截断、非法摘要均不提交本轮候选。

只向 Runtime 传递未归纳的消息正文，不传旧方案快照与审计 metadata。Mastra 临时 Agent 和本轮线程执行后清理；普通聊天的 Memory 行为不变，不启用向量检索或长期用户记忆。

## 接口与部署

BFF `/api/agent-builder` 提供 catalog、sessions、messages、plan 和 apply；Runtime 使用 `/agent-builder/turn`。事件为 NDJSON，未知事件、非法字段和截断明确失败。按单帧限制 200 万字符，多个事件合并在同一网络分片时分别处理。

这是有资源上限的会话管理，不承诺无限历史：未归纳的转发请求保护为 100 万字符，单轮输入最多 4000 字符，单轮回复最多 20000 字符，Runtime 单轮超时 60 秒。完整 Session 回传仍受单帧限制，超大历史分页留待后续实现。

本地入口校验 loopback Host、Origin 和 Fetch Metadata；SaaS 的 BFF 与 Agent 租户白名单继续拒绝搭建能力。两端须同步部署：新 BFF 要求 Runtime 返回有效 contextSnapshot，否则拒绝保存，保留旧方案。旧 Session 没有摘要时仍可加载。

## 验证

```bash
pnpm build
pnpm --filter @orbit/runtime-contracts test
pnpm --filter agent-cli test:builder
pnpm --filter agent-bff test
pnpm check:workflow-boundaries
pnpm check:structure
```

协议测试运行真实 Mastra 与供应商 SDK，对接本地 HTTP 测试端点，覆盖 OpenAI 兼容、OpenAI、Anthropic、Google 和 DeepSeek；不代表这些供应商的全部云模型均已验收。覆盖归纳与复用、连续完整回合、来源伪造、越权工具参数、凭据脱敏、超大目录、取消、并发、幂等、卡片冲突、重启恢复及两端 SaaS 拒绝。

可选真实模型测试默认跳过，显式启用会消耗模型额度；只读已有模型连接，运行数据使用内存，不修改产品卡片或会话：

```bash
ORBIT_BUILDER_MEMORY_LIVE=1 \
ORBIT_BUILDER_MEMORY_LIVE_CONNECTION_ROOT=/absolute/path/to/model-connections \
pnpm --filter agent-cli exec vitest run test/smoke/builder-memory-live.test.ts --no-cache
```

2026-12-05 在本次分支真实测试通过：归纳 1 次，保留 8 条近期消息，4 条有来源的约束，估算输入 4756 / 8000 token；用户只改偏好时，其余方案字段保持不变。

本地验证使用单 worker 依次运行 Agent / BFF 全套，避免与其他工作区重型集成测试争用资源。曾在并发运行时遇到既有嵌套并行与进程重启用例超时，未放宽用例超时或断言；单独复跑与最终串行结果记录在 PR 中。Keycloak / OpenBao 的显式 live 场景不属于本次云端验收。

最终本地结果：Agent 746、BFF 259、runtime-contracts 14、workflow-core 73、service-auth 16、Web 238、Registry 11，共 1357 项通过；默认跳过 7 项需显式环境的 live 测试。另行启用的现有 `deepseek-flash` 连接（OpenAI 兼容接入）真实测试 1 项通过。完整构建、依赖边界、目录结构与 diff 检查通过。
