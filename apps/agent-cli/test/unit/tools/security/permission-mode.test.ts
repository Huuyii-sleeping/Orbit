import { afterEach, describe, expect, it } from "vitest";
import {
  applyToolPermissionMode,
  getToolPermissionMode,
  setToolPermissionMode,
} from "../../../../src/tools/security/permission-mode.js";

const previous = getToolPermissionMode();
afterEach(() => setToolPermissionMode(previous));

describe("tool permission mode", () => {
  it("blocks risky tool execution while in plan mode", () => {
    setToolPermissionMode("plan");
    expect(applyToolPermissionMode("write_file")).toMatchObject({ ok: false });
    expect(applyToolPermissionMode("task_claim")).toMatchObject({ ok: false });
    expect(applyToolPermissionMode("team_mark_inbox_read")).toMatchObject({ ok: false });
    expect(applyToolPermissionMode("read_file")).toBeNull();
  });

  it("auto-accepts only file edits in accept-edits mode", () => {
    setToolPermissionMode("accept-edits");
    expect(applyToolPermissionMode("write_file")).toEqual({ ok: true });
    expect(applyToolPermissionMode("edit_file")).toEqual({ ok: true });
    expect(applyToolPermissionMode("bash")).toBeNull();
  });
});
