import { redactMastraBoundaryValue } from "../adapters/redaction.js";

/** 留存可能跨分片的凭据前缀，文本流与最终文本使用同一脱敏规则。 */
export class BuilderTextRedactor {
  private pending = "";
  private readonly secrets: string[];
  constructor(secrets: string[]) { this.secrets = secrets.filter(secret => secret.length >= 4).sort((a, b) => b.length - a.length); }
  push(delta: string, final = false) {
    this.pending += delta;
    let end = final ? this.pending.length : Math.max(0, this.pending.length - Math.max(0, ...this.secrets.map(secret => secret.length - 1)));
    // 不把一个完整命中的凭据拆到两个输出片段中。
    for (const secret of this.secrets) {
      let start = this.pending.indexOf(secret);
      while (start >= 0 && start < end) {
        if (start + secret.length > end) end = start;
        start = this.pending.indexOf(secret, start + 1);
      }
    }
    const text = String(redactMastraBoundaryValue(this.pending.slice(0, end), this.secrets));
    this.pending = this.pending.slice(end);
    return text;
  }
}
