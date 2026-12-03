import { describe, it, expect } from "vitest";
import { ModelSecretRedactor } from "../../../src/services/model-secret-redactor.js";

describe("模型凭据跨分块脱敏", () => {
  it("任意分块和常见编码均不泄漏凭据；普通文本保持完整", () => {
    const secret = 'sk-secret/"private';
    for (const encoded of [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)]) {
      const text = `before ${encoded} after`;
      for (let split = 0; split <= text.length; split++) {
        const redactor = new ModelSecretRedactor(secret);
        expect(redactor.push(text.slice(0, split)) + redactor.push(text.slice(split)) + redactor.finish()).toBe("before [REDACTED] after");
      }
    }
    const redactor = new ModelSecretRedactor(secret);
    expect([..."正常输出"].map((chunk) => redactor.push(chunk)).join("") + redactor.finish()).toBe("正常输出");
  });
});
