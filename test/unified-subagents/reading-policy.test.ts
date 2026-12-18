import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boundBulkResult, bulkReaderConfig, BULK_RESULT_BYTES, READING_SYSTEM_GUIDANCE, registerReadingPolicy } from "../../pi-toolkit-lib/unified-subagents/reading-policy.js";
import { runInChildSessionContext } from "../../pi-toolkit-lib/unified-subagents/child-context.js";
import { buildAgentRegistry } from "../../pi-toolkit-lib/unified-subagents/agent-types.js";
import { registerUnifiedSubagents } from "../../pi-toolkit-lib/unified-subagents/index.js";

const dirs: string[] = [];
function fixture() {
  const handlers = new Map<string, any>();
  const pi = { on: (n: string, h: any) => handlers.set(n, h), registerCommand: vi.fn(), registerTool: vi.fn() } as any;
  registerReadingPolicy(pi);
  return { pi, handlers };
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function prompt(f: ReturnType<typeof fixture>, messageType = "user") {
  const event = { messageType, systemPrompt: "Base", systemPromptOptions: { sections: {} as Record<string, string> } };
  expect(f.handlers.get("before_agent_start")(event)).toBeUndefined();
  expect(event.systemPromptOptions).not.toHaveProperty("forceSystemPrompt");
  return event.systemPromptOptions.sections["pi-toolkit-reading-policy"];
}

describe("always-on economical reading guidance", () => {
  it("registers only a prompt hook, with no command, read adapter, toggle or counters", () => {
    const f = fixture();
    expect([...f.handlers.keys()]).toEqual(["before_agent_start"]);
    expect(f.pi.registerCommand).not.toHaveBeenCalled();
    expect(f.pi.registerTool).not.toHaveBeenCalled();
    expect(prompt(f)).toBe(READING_SYSTEM_GUIDANCE);
    expect(prompt(f, "custom")).toBe(READING_SYSTEM_GUIDANCE);
    for (const phrase of ["Discover paths", "narrow question", "offset+limit", "redundant reads", "delegated research", 'subagent_type="bulk-reader"', "when useful", "native truncation", "not file content", "Correctness and full-file requirements", "read every required range"]) {
      expect(READING_SYSTEM_GUIDANCE).toContain(phrase);
    }
    expect(READING_SYSTEM_GUIDANCE).not.toMatch(/\/economy|16\s*KiB|enabled|disabled|stats|tokens avoided/);
  });

  it("appends once to a forced prompt and preserves unrelated structured sections", () => {
    const f = fixture();
    const hook = f.handlers.get("before_agent_start");
    const event = { systemPrompt: "Existing", systemPromptOptions: { forceSystemPrompt: "Existing", sections: { other: "Kept" } } };
    const result = hook(event);
    expect(result.systemPrompt).toBe(`Existing\n\n${READING_SYSTEM_GUIDANCE}`);
    expect(hook({ ...event, systemPrompt: result.systemPrompt })).toBeUndefined();
    expect(event.systemPromptOptions.sections).toEqual({ other: "Kept" });
    const structured = { systemPrompt: "Base", systemPromptOptions: { sections: { other: "Kept" } } };
    hook(structured);
    expect(structured.systemPromptOptions.sections).toEqual({ other: "Kept", "pi-toolkit-reading-policy": READING_SYSTEM_GUIDANCE });
  });

  it("gives extension-loading children guidance without recursive managers or commands", async () => {
    const f = fixture();
    await runInChildSessionContext(async () => {
      expect(registerUnifiedSubagents(f.pi)).toBeUndefined();
      expect(prompt(f)).toBe(READING_SYSTEM_GUIDANCE);
    });
    expect([...f.handlers.keys()]).toEqual(["before_agent_start"]);
    expect(f.pi.registerCommand).not.toHaveBeenCalled();
    expect(f.pi.registerTool).not.toHaveBeenCalled();
  });

  it("leaves native reads and canonical structured output untouched, including long lines and errors", async () => {
    const f = fixture();
    const dir = mkdtempSync(join(tmpdir(), "reading-policy-test-")); dirs.push(dir);
    const file = join(dir, "large.txt");
    const native = createReadToolDefinition(dir);
    for (const source of ["x".repeat(20000), "é".repeat(30000), ("evidence\n").repeat(10000)]) {
      writeFileSync(file, source);
      const input = { path: file, offset: 1, limit: 2000 };
      const result = await native.execute("read", input, undefined, undefined, { cwd: dir } as any);
      const canonical = { ...result, structuredContent: result.content[0] };
      const before = structuredClone(canonical);
      expect(f.handlers.has("tool_result")).toBe(false);
      expect(canonical).toEqual(before);
      expect(input).toEqual({ path: file, offset: 1, limit: 2000 });
      if (source.length === 20000) expect(result.content[0]).toEqual({ type: "text", text: source });
    }
    await expect(native.execute("missing", { path: join(dir, "missing") }, undefined, undefined, { cwd: dir } as any)).rejects.toThrow();
  });
});

describe("independent bulk reader", () => {
  it("retains its reserved read-only isolated profile without requiring the policy hook", () => {
    expect(buildAgentRegistry(new Map()).get("bulk-reader")).toBe(bulkReaderConfig);
    expect(bulkReaderConfig.builtinToolNames).toEqual(["read", "grep", "find", "ls"]);
    expect(bulkReaderConfig).toMatchObject({ harness: "pi", extensions: false, skills: false, isolated: true, inheritContext: false, thinking: "low" });
  });
  it("keeps small results exact and bounds Unicode overflow with an exact artifact", () => {
    expect(boundBulkResult("exact findings")).toBe("exact findings");
    const original = "Agent failed: provider error\n" + "😀".repeat(9000);
    const result = boundBulkResult(original);
    expect(Buffer.byteLength(result)).toBeLessThanOrEqual(BULK_RESULT_BYTES);
    expect(result).not.toContain("/economy");
    const path = result.match(/Complete output: (.*)\. Use ranged read/)![1];
    dirs.push(dirname(path));
    expect(readFileSync(path, "utf8")).toBe(original);
  });
});
