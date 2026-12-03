import { useState } from "react";
import type { BrowserIdentityConfiguration, BrowserIdentitySession } from "@orbit/runtime-contracts";
import { TenantWorkflowPage } from "./TenantWorkflowPage";
import { TenantSkillsPage } from "./TenantSkillsPage";
import { TenantAgentsPage } from "./TenantAgentsPage";

/** 仅按部署公开的能力装配 SaaS 页面，组织切换由身份门禁卸载整个容器。 */
export function TenantSaasWorkspace({ config, session, onSessionInvalid }: { config: BrowserIdentityConfiguration; session: BrowserIdentitySession; onSessionInvalid: () => void }) {
  const [page, setPage] = useState<"workflow" | "skills" | "agents">("workflow");
  const skills = config.skillAccess === "restricted";
  return <>
    {skills ? <nav className="tenant-navigation" aria-label="组织工作台"><button aria-current={page === "workflow" ? "page" : undefined} onClick={() => setPage("workflow")}>工作流</button><button aria-current={page === "skills" ? "page" : undefined} onClick={() => setPage("skills")}>技能管理</button><button aria-current={page === "agents" ? "page" : undefined} onClick={() => setPage("agents")}>Agent 配置</button></nav> : null}
    {skills && page === "skills" ? <TenantSkillsPage session={session} onSessionInvalid={onSessionInvalid} />
      : skills && page === "agents" ? <TenantAgentsPage session={session} onSessionInvalid={onSessionInvalid} />
      : config.workflowAccess === "restricted" ? <TenantWorkflowPage session={session} onSessionInvalid={onSessionInvalid} />
      : <main className="tenant-entry"><h1>工作流尚未开放</h1><p>当前可登录并选择组织，工作流服务等待部署验收。</p></main>}
  </>;
}
