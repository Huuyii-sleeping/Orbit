import { pathId, readJsonObject, revision, UsageError } from "./input.js";

const file = { file: { type: "string" } };
const revisionOption = { revision: { type: "string" } };
const notes = { notes: { type: "string" } };

/** 产品命令、帮助和对应的 BFF API。请求与响应沿用产品的 JSON 格式。 */
export const commands = {
  status: { summary: "检查 BFF 和 Agent 服务", run: (api) => api("health") },
  "agent list": { summary: "列出 Agent 配置", run: (api) => api("agents") },
  "agent create": {
    summary: "从 JSON 创建 Agent",
    usage: "--file <json>",
    options: file,
    run: async (api, _, { file }) => api("agents", "POST", await readJsonObject(file)),
  },
  "agent update": {
    summary: "更新 Agent 草稿",
    args: ["agent-id"],
    usage: "--revision <n> --file <json>",
    options: { ...file, ...revisionOption },
    run: async (api, [id], options) => {
      const expectedRevision = revision(options.revision);
      return api(`agents/${pathId(id)}`, "PUT", { ...await readJsonObject(options.file), revision: expectedRevision });
    },
  },
  "agent versions": {
    summary: "列出 Agent 的已发布版本",
    args: ["agent-id"],
    run: (api, [id]) => api(`agent-versions?agentProfileId=${pathId(id)}`),
  },
  "agent publish": {
    summary: "发布当前 Agent 草稿",
    args: ["agent-id"],
    usage: "[--notes <text>]",
    options: notes,
    run: (api, [id], { notes }) => api(`agents/${pathId(id)}/versions`, "POST", { releaseNotes: notes }),
  },
  "session list": { summary: "列出聊天会话", run: (api) => api("sessions") },
  "session new": {
    summary: "开启默认助手或指定 Agent 的会话",
    usage: "[--agent <agent-id>]",
    options: { agent: { type: "string" } },
    run: async (api, _, { agent: id }) => {
      if (id === undefined) return api("sessions", "POST", { agent: null });
      if (!id.trim()) throw new UsageError("请用 --agent 指定 Agent ID。");
      const { agents } = await api("agents");
      if (!Array.isArray(agents)) throw new Error("Orbit 返回的 Agent 列表无效。");
      const agent = agents.find((item) => item.id === id);
      if (!agent) throw new Error(`找不到 Agent ${id}。`);
      return api("sessions", "POST", { agent: { id: agent.id, name: agent.name, skills: agent.skills } });
    },
  },
  "session show": {
    summary: "查看会话及消息记录",
    args: ["session-id"],
    run: (api, [id]) => api(`sessions/${pathId(id)}`),
  },
  "session send": {
    summary: "向会话发送消息并返回助手回复",
    args: ["session-id", "message"],
    run: (api, [id, message]) => api(`sessions/${pathId(id)}/messages`, "POST", { message }),
  },
  "sop list": { summary: "列出 SOP 草稿", run: (api) => api("sops") },
  "sop show": {
    summary: "查看 SOP 草稿",
    args: ["sop-id"],
    run: (api, [id]) => api(`sops/${pathId(id)}`),
  },
  "sop import": {
    summary: "导入 JSON 为新草稿",
    usage: "--file <json>",
    options: file,
    run: async (api, _, { file }) => api("sops/import", "POST", { draft: await readJsonObject(file) }),
  },
  "sop export": {
    summary: "输出可重新导入的 SOP JSON",
    args: ["sop-id"],
    run: async (api, [id]) => {
      const { data } = await api(`sops/${pathId(id)}/export`);
      if (!data) throw new Error("Orbit 未返回 SOP 定义。");
      return data;
    },
  },
  "sop update": {
    summary: "按指定 revision 保存 SOP 草稿",
    args: ["sop-id"],
    usage: "--revision <n> --file <json>",
    options: { ...file, ...revisionOption },
    run: async (api, [id], options) => api(`sops/${pathId(id)}`, "PUT", {
      expectedRevision: revision(options.revision),
      draft: await readJsonObject(options.file),
    }),
  },
  "sop versions": {
    summary: "列出 SOP 的已发布版本",
    args: ["sop-id"],
    run: (api, [id]) => api(`sops/${pathId(id)}/versions`),
  },
  "sop publish": {
    summary: "发布指定 revision 的草稿",
    args: ["sop-id"],
    usage: "--revision <n> [--notes <text>]",
    options: { ...revisionOption, ...notes },
    run: async (api, [id], options) => api(`sops/${pathId(id)}/publish`, "POST", {
      expectedRevision: revision(options.revision),
      releaseNotes: options.notes,
    }),
  },
  "sop run": {
    summary: "启动服务端草稿或已发布版本",
    args: ["sop-id"],
    usage: "(--draft | --version <version-id>) [--file <inputs-json>]",
    options: { ...file, draft: { type: "boolean" }, version: { type: "string" } },
    run: async (api, [workflowId], { draft, version, file }) => {
      if (draft ? version !== undefined : !version?.trim()) {
        throw new UsageError("请在 --draft 和 --version <version-id> 中选择一项。");
      }
      return api("workflow-runs", "POST", {
        workflowId,
        mode: draft ? "draft" : "production",
        versionId: version,
        inputs: file === undefined ? undefined : await readJsonObject(file),
      });
    },
  },
  "run list": {
    summary: "列出指定 SOP 的运行记录",
    args: ["sop-id"],
    run: (api, [id]) => api(`workflow-runs?workflowId=${pathId(id)}`),
  },
  "run show": {
    summary: "查看运行状态、节点结果和审批信息",
    args: ["run-id"],
    run: (api, [id]) => api(`workflow-runs/${pathId(id)}`),
  },
  "run resume": {
    summary: "审批或拒绝某个等待中的运行",
    args: ["run-id", "interrupt-id", "approve|reject"],
    usage: "--key <idempotency-key> [--file <data-json>]",
    options: { ...file, key: { type: "string" } },
    run: async (api, [id, interruptId, action], { key, file }) => {
      if (!["approve", "reject"].includes(action) || !key?.trim()) {
        throw new UsageError("指定 approve 或 reject，并用 --key 提供本次决定的幂等键。");
      }
      return api(`workflow-runs/${pathId(id)}/resume`, "POST", {
        interruptId,
        action,
        idempotencyKey: key,
        data: file === undefined ? undefined : await readJsonObject(file),
      });
    },
  },
  "run cancel": {
    summary: "取消一次 SOP 运行",
    args: ["run-id"],
    run: (api, [id]) => api(`workflow-runs/${pathId(id)}/cancel`, "POST"),
  },
  "skill list": { summary: "查看技能目录", run: (api) => api("skills") },
  "model list": { summary: "查看模型连接", run: (api) => api("model-connections") },
};
