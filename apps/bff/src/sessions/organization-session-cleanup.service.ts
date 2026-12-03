import type { OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { runWithServiceTenant } from "@orbit/service-auth";
import { OrganizationSessionsRepository } from "./organization-sessions.repository.js";
import { AgentProxyService } from "../runtime-connection/agent-proxy.service.js";

/** tombstone/保留期驱动的重试清理；只清理组织会话拥有的 Memory、摘要、事件与执行输入。 */
export class OrganizationSessionCleanupService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>; private running?: Promise<void>; private stopped = false;
  constructor(private readonly repository: OrganizationSessionsRepository, private readonly agent: AgentProxyService, private readonly enabled = true) {}
  onModuleInit() { if (this.enabled) { this.timer = setInterval(() => { void this.sweep().catch(() => console.error("Session memory cleanup failed; tombstones remain pending")); }, 5_000); this.timer.unref(); } }
  async onModuleDestroy() { this.stopped = true; clearInterval(this.timer); await this.running; }
  sweep(): Promise<void> {
    if (this.running) return this.running;
    const job = (async () => {
      for (const candidate of this.repository.cleanupCandidates()) {
        if (this.stopped) return;
        await runWithServiceTenant(candidate, async () => {
          const result = await this.agent.proxyJson({ method: "DELETE", pathname: `/organization-chat/${encodeURIComponent(candidate.id)}` });
          if (result.ok && result.status === 200 && (result.body as { ok?: boolean }).ok === true) this.repository.markCleaned(candidate.id);
        });
      }
    })();
    this.running = job.finally(() => { this.running = undefined; }); return this.running;
  }
}
