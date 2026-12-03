# M2：组织模型连接、凭据隔离与执行保障

更新：2026-11-29。M2 的服务端功能已接通：组织连接管理、固定版本发布/启动校验、OpenBao 独立凭据读取、无工具 LLM 执行、SSRF 出口、调用额度与用量账本。默认不开启模型能力；本机验收与目标部署验收分开记录。

## 调用链与数据归属

```mermaid
sequenceDiagram
    participant U as 已登录用户
    participant B as BFF / 产品 SQLite
    participant A as Agent / Mastra
    participant V as OpenBao KV v2
    participant E as 受控模型出口
    U->>B: 固定组织连接引用启动 Workflow
    B->>B: workflow.run + model.use / 组织归属与停用检查
    B->>A: 服务 Bearer + 可信租户 / 工作流快照（无密钥）
    A->>B: 每次调用重新解析连接并原子预留额度
    B-->>A: 固定配置、凭据名称/版本、调用回执
    A->>V: 独立 data-only 身份读取精确版本
    V-->>A: API Key（不缓存）
    A->>E: Mastra 原生协议 / 一次性回环代理
    E->>E: 公网 IP 校验 + DNS 绑定 socket + 标准 TLS
    E-->>A: 有界流式响应
    A->>B: 幂等结算已知或未知用量
    A-->>U: 经 BFF 返回运行结果 / SSE
```

| 数据 | 保存位置 | 边界 |
| --- | --- | --- |
| 连接配置、固定凭据名称/版本 | 产品 SQLite v10 | `issuer + tenantId` 复合组织键；不保存 API Key |
| 调用预留、用量与结算 | 产品 SQLite v11 | 组织复合键、事务准入、不可变结算；保留 90 天 |
| API Key 与版本历史 | OpenBao KV v2 | 运维通过 OpenBao 原生工具写入；BFF 无 data 权限 |
| BFF / Agent 的 OpenBao Token | 各自的私有 sink 文件 | 成熟 OpenBao Agent 认证和续期；应用逐次重读 |
| 运行快照、事件与发布版本 | 原产品与 Runtime 存储 | 只含连接引用，不含密钥；组织归属沿用 M1 |

组织命名同时包含 issuer，避免不同 IdP 的同名组织碰撞。本机 CLI 的模型目录、部署别名、环境模型 Key 不能被租户执行借用；标准供应商解析继续复用 Mastra，未引入第二套执行引擎或自研供应商 SDK。

## 连接管理、权限与固定修订

公共路径 `/api/organization-model-connections` 提供分页列表、单条查询、创建、更新、停用与恢复。`GET /api/organization-model-connections/usage/today` 返回当前组织的 UTC 当日用量聚合。列表默认 50、最多 100；每组织最多 100 个连接、1,000 条配置修订，删除仍占额，达到上限仍允许停用/恢复。

| 权限 | 默认角色 | 含义 |
| --- | --- | --- |
| `model.read` | editor、operator、admin | 连接元数据和本组织用量聚合 |
| `model.manage` | admin | 创建、修改、停用、恢复 |
| `model.use` | editor、operator、admin | 启动包含模型的工作流 |

publisher 可以审核并发布合法固定引用，不因此获得配置或凭据读取权。角色由 IdP 签名声明建立；浏览器字段不能授予权限。服务端成功 mutation 与业务审计同事务，审计不保存连接正文、密钥或供应商响应。

示例连接输入不包含 API Key：

```json
{
  "name": "组织写作模型",
  "provider": "openai-compatible",
  "modelId": "writer",
  "baseUrl": "https://models.example.com/v1",
  "credential": { "name": "primary", "version": 2 }
}
```

供应商限定 `openai-compatible`、`openai`、`anthropic`、`google`、`deepseek`。兼容格式必须指定 HTTPS baseUrl；原生格式可使用 Mastra 注册的供应商默认地址。保存连接只验证固定 OpenBao metadata，不尝试调用收费模型，也不保证模型端点可用。

- 创建生成 `org-connection:<uuid>` 不可变引用，目录 revision 从 1 开始。
- 更新提交 `expectedRevision`，生成新引用；旧版本继续固定旧配置、旧凭据版本。
- 停用/恢复也递增目录 revision，不修改历史配置。停用阻止所有历史引用的新调用。
- OpenBao 异步检查返回后，SQLite 写事务再次比较 revision；并发旧请求返回 409。
- 发布递归检查 LLM、Iteration/Loop、子工作流及固定 Agent 版本，拒绝全局别名、本机连接、跨组织/issuer 引用及缺省模型；hash 异步窗口结束后再次检查停用。
- 启动草稿、单节点试跑和生产快照时独立检查 `model.use`。每次实际调用还通过内部控制面重查连接，已等待审批或重启恢复的运行也不能绕过后续停用。

授权发起人启动后，固定运行可由同组织合法审批者恢复；这不授予审批者独立启动模型的权限。停用影响后续调用，不承诺追溯中断已经发送到供应商的请求；正在运行的任务通过运行取消接口终止。

## 执行端凭据与成熟 OpenBao 组件

路径完全由可信组织与受控名称生成：

```text
organizations/<sha256(JSON.stringify([issuer, tenantId]))>/models/<credential.name>
```

哈希仅用于命名，ACL 才是授权机制。名称只接受 1～80 个字母、数字、下划线、连字符，禁止路径穿越。KV data 约定 `{ "apiKey": "..." }`；每次读取精确 `?version=N`，校验返回版本、删除/销毁状态、非空值、控制字符与大小，禁止 latest、环境凭据 fallback 和永久缓存。

BFF 与执行端使用不同 AppRole/Token。一个组织的最小策略：

```hcl
# BFF policy；不授予 data、写入、删除、销毁权限。
path "orbit-models/metadata/organizations/ORG_HASH/models/*" {
  capabilities = ["read"]
}
# 独立 Agent policy；不授予 metadata、写入、删除、销毁权限。
path "orbit-models/data/organizations/ORG_HASH/models/*" {
  capabilities = ["read"]
}
```

只给服务需要处理的组织追加策略。应用的组织边界仍独立成立，不能用路径哈希或宽泛 `organizations/*` 代替 ACL。BFF 先检查 metadata 后保存引用，执行端在实际调用前读取 Key，因此两端不需要跨系统写事务。

生产认证和续期交给 OpenBao Agent。示例配置分别实例化两份，使用不同的角色、Secret ID 和 sink 路径：

```hcl
vault {
  address = "https://bao.example.com"
  ca_cert = "/run/orbit-secrets/openbao-ca.pem"
}
auto_auth {
  method "approle" {
    mount_path = "auth/approle"
    config = {
      role_id_file_path = "/run/orbit-secrets/role-id"
      secret_id_file_path = "/run/orbit-secrets/secret-id"
      remove_secret_id_file_after_reading = true
    }
  }
  sink "file" {
    config = {
      path = "/run/orbit-secrets/bff-openbao-token"
      mode = 0600
    }
  }
}
```

初始化、解封、AppRole 分发、Secret ID 再认证、TLS、持久化、审计与备份采用 OpenBao 原生部署流程；Token 轮换不要求重启 Orbit。sink 必须是无组/其他用户权限的普通文件，禁止符号链接，最多 8 KiB；建议由 Agent 原子替换。应用不签发或续期 Token，不使用 root Token，不在浏览器配置中传递 Token。Secret ID 的有效期和使用次数必须允许预期的 Agent 重启/再认证，不能只验证一次初始登录。

OpenBao 访问保留标准 TLS、禁止重定向，5 秒总时限和 64 KiB 响应上限。Token 缺失、撤销、过期、版本失效或畸形响应都明确失败，错误不携带原始正文、Token 或 cause。

## 模型出口与故障处理

Mastra 当前 Gateway 没有受控 fetch 注入参数，因此每次调用创建一个只监听 `127.0.0.1` 的临时代理，使用 256-bit 一次性能力路径。Mastra SDK 只得到临时地址和占位 Key；真实 Key 在受控出口按供应商要求注入，不注册到进程级 Agent 缓存或 Memory。该代理不实现供应商协议，只转发原生 SDK 请求，并在结束时关闭连接与监听。

- 外部地址只允许无 userinfo/query/fragment 的 HTTPS；实际连接拒绝内网、回环、link-local、metadata、CGNAT、保留地址、映射/转换/隧道 IPv6。
- 使用成熟 `ipaddr.js` 分类 IP；DNS 必须全部解析为公网地址，混合答案拒绝。
- 校验后的地址直接提供给 socket lookup 回调，不做检查后再次解析；每次新连接重新验证。原 hostname 继续参与 SNI 和证书校验。
- 不使用环境代理，不跟随供应商重定向；固定同源路径，只转发必要协议字段，真实认证头由服务端注入。
- 单次代理只接受一个 POST；请求体上限 64 KiB、响应 1 MiB，只接受 JSON/SSE 与未压缩响应。原始错误正文和任意响应头不会进入 SDK。
- 原始响应和 text-delta 均跨分块脱敏已知 Key 及其常见编码。供应商是受信外部处理方，不能据此承诺识别任意编码的数据外泄。
- 整次调用最多 60 秒；工作流节点可要求更短时限。取消传播到 SDK、代理与供应商 socket；结算另有最多 5 秒时限。
- 不自动选择其他模型，不自动重试物理请求。组织模型错误不会被工作流的重试/default 输出掩盖；每次新尝试必须重新授权、读取凭据并预留额度。

模型协议测试使用真实 Mastra/SDK；公共地址/DNS/重定向防护单独验证。部署网络还应阻断模型进程访问内网与 metadata，防止自定义路由、NAT 或网络拓扑使公网 IP 在网络层映射到内部服务。

## 并发、额度与未知用量

以下为首批约 10 个组织、峰值 10 个模型调用的固定保护策略，统一定义在 `runtime-contracts`。不是订阅账单或供应商金额上限。

| 保护项 | 当前策略 |
| --- | --- |
| 单组织 / 全局并行模型调用 | 2 / 10 |
| 单组织一分钟 / UTC 当日调用次数 | 20 / 100 |
| UTC 当日 Token 预算 | 1,000,000 |
| 每次预留预算 / 最大输出 | 9,216 / 1,024 tokens |
| system prompt + prompt | 最多 6,000 UTF-8 字节 |
| 调用总时限 / 准入租约 | 60 / 70 秒 |
| 用量账本保留 | 90 天 |

BFF 在 SQLite `BEGIN IMMEDIATE` 事务内重查连接、组织/全局并发、滚动分钟、日次数与剩余预算，然后插入预留记录；不能先检查后在另一个异步步骤扣额。跨 UTC 午夜也不能绕过滚动分钟限制。凭据读取或供应商调用失败仍占一次尝试和保守预算，避免失败风暴变成免费重试。

成功且报告有效、非零的 input/output 用量时按报告结算；没有报告、两个值均为零、失败或取消时，记录 unknown 并保留预留量。未知用量不显示为“零消耗”；供应商报告超出预留时如实记账并阻止超额后的新调用。不同模型价格、推理用量与账单差异仍以供应商为准。

结算按组织、调用 ID 幂等；同 ID 不同报告返回 409，跨组织或 issuer 返回 404。结算失败会让运行明确失败，未结算记录继续保守占用预算。进程退出后，70 秒租约释放并发槽位，日预算不退款；重启不会清空账本。SQLite 事务保护共享产品库中的准入，当前部署约束仍为单 BFF、单 Agent；分布式调度和多副本执行属于 M5。

恢复旧产品库备份前必须暂停模型流量，并核对恢复点之后的消耗；无法核对时保持模型开关关闭直至新 UTC 日，避免恢复旧账本重新获得当日额度。

## 部署与默认开关

BFF：

```dotenv
BFF_SAAS_WORKFLOW_ACCESS=restricted
BFF_SAAS_MODEL_ACCESS=restricted
OPENBAO_ADDR=https://bao.example.com
OPENBAO_MODEL_MOUNT=orbit-models
OPENBAO_TOKEN_FILE=/run/orbit-secrets/bff-openbao-token
```

Agent：

```dotenv
AGENT_SAAS_MODEL_ACCESS=restricted
MODEL_CONTROL_BASE_URL=https://bff-internal.example.com
OPENBAO_ADDR=https://bao.example.com
OPENBAO_MODEL_MOUNT=orbit-models
OPENBAO_EXECUTOR_TOKEN_FILE=/run/orbit-secrets/agent-openbao-token
```

两端继续使用 M1 的 `AGENT_SERVICE_TOKEN` 与可信服务租户 header；该 Token 只属于服务端。`/internal/models/*` 专供 Agent，必须同时通过 Bearer 与单一可信租户身份校验，不接受浏览器 Cookie 认证，也不经过用户态 OIDC 登录。应由入口代理/网络策略限制为服务网络可达。BFF 公共模型路径仍执行 OIDC、组织上下文、同源请求和领域权限。

两个模型开关默认 `disabled`。BFF 开启模型必须同时开启受限 Workflow；Agent 开启但配置不完整时启动失败。公共 auth/config 协议与页面保持兼容。当前交付为 Server API 和无工具 LLM 工作流，未新增组织模型管理页面；本地 `/api/model-connections` 不向租户开放。关闭执行开关后仍可查询本组织历史与取消已有运行，不能恢复模型执行。

## 验收范围

```bash
pnpm build
pnpm --workspace-concurrency=1 -r test --maxWorkers=2 --minWorkers=1
pnpm test:models:saas
pnpm exec node scripts/run-keycloak-smoke.mjs --browser --capacity
pnpm check:structure
pnpm check:workflow-boundaries
git diff --check
```

`test:models:saas` 启动隔离 OpenBao 2.4.0 与 Keycloak 26.4.7，使用随机初始化 Token、专用 mount/realm、两种最小 ACL 和 HTTPS。覆盖控制面、固定版本、Token 撤销/轮换、删除/恢复/销毁、真实 OIDC、独立 Agent、Mastra 执行、两组织并发使用不同 Key、SSE、失败记账、取消、重启，以及等待审批期间停用后恢复拒绝。测试结束自动清理临时容器、文件与数据库，不访问用户既有数据。

模型供应商是隔离的 HTTPS 协议 fixture，不调用收费模型；测试代码通过依赖注入将供应商连接指向 fixture，生产没有对应绕过配置。公网 DNS/地址/重定向与响应限制另有独立回归。本机通过不代表生产网络、真实供应商计费和部署容量已通过；目标 OpenBao 持久化、Agent 自动认证续期/再认证、备份恢复与长期运行继续在 M6/M7 部署验收中完成。保留既有 Mastra/LibSQL checkpoint `SQLITE_BUSY` 警告，未声称修复。

## 2026-11-29 最终验收记录

| 检查 | 结果 |
| --- | --- |
| `pnpm build` | 全仓构建通过 |
| `pnpm --workspace-concurrency=1 -r test --maxWorkers=2 --minWorkers=1` | 1,088 项通过；6 项 live 按设计跳过，不计入通过数 |
| `pnpm test:models:saas` | OpenBao 2 项、Keycloak/API 与 M2 模型全链各 1 项，共 4 项通过 |
| 真实 Chrome 复验 | Keycloak/API 与浏览器共 2 项通过，登录/组织/修订/审批/取消/多页签回归正常 |
| 10 组织容量用例 | 10 waiting、10 SSE、60.02 秒 600 次查询全部成功；P95 69.14 ms、P99 71.46 ms、最大 77.25 ms |
| 用量账本关闭/重开 SQLite | 已结算与未结算预留、次数和用量均保留；定向 5 项模型额度测试通过 |
| Key 未落盘检查 | 本轮产品 SQLite/WAL、Runtime snapshot/journal、框架日志中未发现测试 API Key |
| 结构 / Workflow 依赖边界 / diff / 文档相对链接 | 通过 |

首次完整入口加载因 BFF 未直接声明 Express 失败，已补为生产依赖。真实链路的取消断言误写成 200，按既有 202 约定修正后通过。浏览器首次缺少 Playwright 加载入口失败，已将 1.62.1 固定为 BFF 开发依赖，并验证仓库导入；复验使用已安装的同版本宿主运行时与本机 Chrome，通过后才记录验收成功。浏览器二进制仍需测试环境安装或通过 `ORBIT_BROWSER_EXECUTABLE` 指定，不进入生产包。

容量数据是 M1 等待审批场景，不代表 10 个真实供应商模型的性能 SLA。M2 模型并发上限通过原子额度回归验证；完整模型链路验证两个组织并发使用各自 Key。未调用收费模型，不宣称真实供应商配额、计费、目标部署和长期可用性已验收。既有 LibSQL checkpoint 警告保留跟踪。临时服务与测试目录已清理；提交和推送另按用户验收指令执行。
