# 单机运维与恢复演练

## 指标和告警

BFF 与 Agent 设置独立的 `ORBIT_METRICS_TOKEN` 后提供 `GET /internal/metrics`，采集端使用 Bearer 认证。采集凭据只发给 Prometheus，使用专用值并与服务间凭据分开。Prometheus 从权限受限的文件读取凭据，采集端点通过内网访问。[采集配置](../ops/monitoring/workflow-metrics.yml)

| 指标 | 读法 |
| --- | --- |
| `orbit_workflow_http_requests_total` | 按服务、操作和响应类别统计请求，可用 `5xx` 与全部请求的速率计算错误率 |
| `orbit_workflow_http_duration_seconds` | 普通工作流 HTTP 请求耗时分布，SSE 长连接单独用请求计数观察 |
| `orbit_workflow_runs_total` | Agent 持久化后进入成功、失败、取消的运行，成功率使用成功数除以成功与失败之和 |
| `orbit_workflow_startup_seconds` | Agent 从创建运行到开始执行的延迟，以已进入终态且有开始时间的样本统计。当前部署即时准入或拒绝，排队指标留待引入队列后添加 |
| `orbit_model_invocations_total`、`orbit_model_invocation_duration_seconds` | 已预留额度的组织模型调用次数、耗时、执行结果与结算状态 |
| `orbit_model_tokens_total` | 已成功结算且供应商返回可信用量的输入和输出 Token |
| `orbit_process_cpu_seconds_total`、`orbit_process_resident_memory_bytes` | 服务进程 CPU 时间与驻留内存 |

计数随进程重启归零，查询使用 `rate()` 或 `increase()`。指标使用固定操作和结果标签。排查个别请求时转到技术日志按 `requestId` 和 `runId` 查找。探针告警、工作流错误率和采集故障由值班平台接收，首次接入时在隔离环境验证触发与恢复。[M6 路线图](server-development-roadmap.md#m6可观测性限额与运维)

`OrbitWorkflowHttpErrors` 使用 BFF 工作流请求指标。过去 5 分钟至少有 5 次 5xx 且错误率达到 10%，持续 2 分钟后告警。

## 技术日志和业务审计

技术日志输出到进程标准输出，由部署侧采集。应用运维可读取，建议试运行保留 14 天并由日志系统按日轮换和自动删除。业务审计由产品数据库持久化，包含可信操作者和组织归属。备份和导出仅供获授权的运维或审计责任人使用。试运行期间保留业务审计，目标环境须确认业务审计保留期和归档容量后再启用清理策略。现有审计触发器限制普通更新和删除。[业务审计](organization-authorization.md#操作审计与故障语义)

## 备份、升级与回滚

1. 停止入口写入和新任务，优先等待在途运行收敛，再按正常停机流程关闭 BFF 和 Agent。
2. 记录应用版本、迁移版本、备份时间及数据目录。为产品库、BFF 业务 SQLite 和 OIDC 会话库创建 SQLite 备份。保存停止后的 Agent 运行目录，包含 Mastra 快照、产品与原生运行 ID 映射、事件和审批回执。另保存部署使用的技能存储和会话签名密钥。数据副本与凭据按各自权限保存。
3. 同一维护窗口备份 OpenBao，核对实际存储后端。文件后端在停机后复制持久目录，Raft 后端使用原生快照。保留恢复所需的解封材料，应用使用的 Token sink 在恢复后由 OpenBao Agent 重新生成。
4. 把备份恢复到独立的数据目录，按 OpenBao、Agent、BFF 的顺序启动。核对产品库迁移版本、旧会话、组织归属、固定凭据版本、等待审批和 SSE 回放。验收后恢复流量。
5. 升级前保留上一发布版本与对应快照。回滚时启动上一版本及整套升级前数据副本，并核查维护窗口后产生的数据再决定切换。

执行端 Token 通过 OpenBao Agent 自动续期，并在到达最大 TTL 后重新认证和写入 sink。应用每次读取当前文件，文件权限应为 `0600`。轮换服务间 Bearer 令牌时，在维护窗口同步修改 BFF 与 Agent，重启后检查就绪、鉴权和请求链路。

## 验收与计时

- `pnpm --filter agent-bff test test/smoke/m1d-full-entrypoint.test.ts` 从备份在空目录重启。验证原会话打开等待中的运行、完成审批、恢复事件回放，以及审计和组织边界。测试门槛为 20 秒。
- `pnpm test:recovery:openbao` 恢复独立的 OpenBao 文件后端，验证 KV v2 固定版本、AppRole Token 续期及重新认证后的 sink 文件和凭据读取。
- 演练记录归档备份截止时间、最后可恢复业务写入和恢复完成时间。RPO 以故障时间与最后可恢复写入的差值衡量，RTO 从故障开始到业务验证成功。目标环境需确认可接受的 RPO、RTO，按真实数据量复测，并验证告警通知及接收人。
