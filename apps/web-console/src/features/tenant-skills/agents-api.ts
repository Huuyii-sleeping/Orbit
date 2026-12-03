import type { BrowserIdentitySession, OrganizationAgentProfile, OrganizationAgentInput, OrganizationModelConnectionsPage } from "@orbit/runtime-contracts";
import type { AgentVersion } from "@orbit/workflow-core";
import { jsonRequest, requestJson } from "../../api/client";

/** 无工具组织 Agent 的草稿与发布控制面。 */
export function organizationAgentApi(session: BrowserIdentitySession, signal: AbortSignal) {
  const call = async <T>(path: string, init?: RequestInit) => (await requestJson<{ data: T }>(path, { ...init, signal }, session)).data;
  const root = "/api/organization-agents";
  return {
    list: () => call<OrganizationAgentProfile[]>(root),
    save: (input: OrganizationAgentInput, id?: string) => call<OrganizationAgentProfile>(`${root}${id ? `/${encodeURIComponent(id)}` : ""}`, jsonRequest(id ? "PUT" : "POST", input)),
    versions: (id: string) => call<AgentVersion[]>(`${root}/${encodeURIComponent(id)}/versions`),
    publish: (value: OrganizationAgentProfile) => call<AgentVersion>(`${root}/${encodeURIComponent(value.id)}/versions`, jsonRequest("POST", { expectedRevision: value.revision })),
    models: (cursor = "") => call<OrganizationModelConnectionsPage>(`/api/organization-model-connections?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`),
  };
}
