import type { AgentConfiguration, AgentVersionSkillBinding } from "@orbit/workflow-core";

/** SaaS Agent 草稿控制面契约；技能绑定由服务端解析，运行配置复用产品领域类型。 */
export type OrganizationAgentProfile = {
  id: string; revision: number; name: string; systemPrompt: string;
  skills: AgentVersionSkillBinding[]; configuration?: AgentConfiguration; createdAt: number; updatedAt: number;
};
/** 编辑只接受固定引用和预期修订，浏览器不能指定工具或技能哈希。 */
export type OrganizationAgentInput = {
  name: string; instructions: string; modelReference: string; skillReferences: string[]; expectedRevision?: number;
};
