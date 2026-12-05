import { expect, it } from "vitest";
import { BuilderTextRedactor } from "../../../../src/mastra/builder/builder-text-redactor.js";
it("所有分片边界下均不泄露完整凭据，尾部中文保留", () => {
  const text = "说明 key-12345 和 key-abcde，结束。";
  for (let size = 1; size <= text.length; size++) {
    const redactor = new BuilderTextRedactor(["key-12345", "key-abcde"]);
    let output = "";
    for (let i = 0; i < text.length; i += size) output += redactor.push(text.slice(i, i + size));
    output += redactor.push("", true);
    expect(output).toBe("说明 [REDACTED] 和 [REDACTED]，结束。");
  }
});
it("凭据相互包含时优先移除完整的长凭据", () => {
  const redactor = new BuilderTextRedactor(["key-1234", "key-12345678"]);
  expect(redactor.push("key-12345678", true)).toBe("[REDACTED]");
});
it("无凭据时不延迟文本，短文本在结束时释放", () => {
  expect(new BuilderTextRedactor([]).push("你好")).toBe("你好");
  const redactor = new BuilderTextRedactor(["secret-key"]);
  expect(redactor.push("你好")).toBe("");
  expect(redactor.push("", true)).toBe("你好");
});
