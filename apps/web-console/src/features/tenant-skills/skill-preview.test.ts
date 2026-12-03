import { describe, expect, it } from "vitest";
import { compareSkillFiles, parseSkillPreview } from "./skill-preview";

describe("说明型技能预览", () => {
  it("纯文本保留 HTML 与命令，不将内容转成可执行结构", () => {
    const value = { files: [{ path: "SKILL.md", content: '<script>alert(1)</script>\ncurl https://example.com' }, { path: "skill.json", content: '{}' }] };
    expect(parseSkillPreview(JSON.stringify(value))).toEqual(value);
    expect(() => parseSkillPreview('{"files":[],"actor":"platform"}')).toThrow();
    expect(() => parseSkillPreview(JSON.stringify({ files: [{ path: "x", content: "中".repeat(22_000) }] }))).toThrow(/64 KiB/);
  });
  it("文件对比区分新增、修改、删除，保留空文本并省略未变文件", () => {
    const before = { files: [{ path: "same.md", content: "same" }, { path: "change.txt", content: "before" }, { path: "delete.md", content: "" }] };
    const after = { files: [{ path: "same.md", content: "same" }, { path: "change.txt", content: "after" }, { path: "add.txt", content: "" }] };
    expect(compareSkillFiles(before, after)).toEqual([
      { path: "add.txt", before: undefined, after: "", kind: "新增" },
      { path: "change.txt", before: "before", after: "after", kind: "修改" },
      { path: "delete.md", before: "", after: undefined, kind: "删除" },
    ]);
  });
});
