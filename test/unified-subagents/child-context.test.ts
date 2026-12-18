import { describe, expect, it, vi } from "vitest";
import { inChildSessionContext, runInChildSessionContext } from "../../pi-toolkit-lib/unified-subagents/child-context.js";
import { registerUnifiedSubagents as subagentsExtension } from "../../pi-toolkit-lib/unified-subagents/index.js";

describe("child session async context", () => {
  it("is scoped to the child async branch", async () => {
    expect(inChildSessionContext()).toBe(false);
    await runInChildSessionContext(async () => {
      expect(inChildSessionContext()).toBe(true);
      await Promise.resolve();
      expect(inChildSessionContext()).toBe(true);
    });
    expect(inChildSessionContext()).toBe(false);
  });

  it("limits child resource registration to reading guidance, without another extension manager", async () => {
    const on = vi.fn();
    const pi = new Proxy({ on }, {
      get: (target, property) => {
        if (property === "on") return target.on;
        throw new Error(`child extension must not access ${String(property)}`);
      },
    });

    await runInChildSessionContext(async () => {
      expect(subagentsExtension(pi as any)).toBeUndefined();
    });
    expect(on).toHaveBeenCalledExactlyOnceWith("before_agent_start", expect.any(Function));
  });
});
