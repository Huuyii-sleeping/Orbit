/** 跨网络/SSE 文本分块保留尾部，避免凭据分块或常见编码后进入日志、事件与快照。 */
export class ModelSecretRedactor {
  private pending = "";
  private readonly patterns: string[];
  private readonly tail: number;
  constructor(secret: string) {
    this.patterns = [...new Set([secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)])].filter(Boolean).sort((a, b) => b.length - a.length);
    this.tail = Math.max(...this.patterns.map((value) => value.length), 1) - 1;
  }
  push(chunk: string) {
    this.pending += chunk;
    for (const pattern of this.patterns) this.pending = this.pending.split(pattern).join("[REDACTED]");
    const length = Math.max(0, this.pending.length - this.tail);
    const safe = this.pending.slice(0, length); this.pending = this.pending.slice(length);
    return safe;
  }
  finish() { const safe = this.pending; this.pending = ""; return safe; }
}
