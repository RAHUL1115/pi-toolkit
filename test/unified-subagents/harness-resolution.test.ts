import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveHarnessInvocation } from "../../pi-toolkit-lib/unified-subagents/harness-resolution.js";
import type { AgentConfig } from "../../pi-toolkit-lib/unified-subagents/types.js";
import { nativeHarnessUnavailableReason } from "../../pi-toolkit-lib/unified-subagents/native-model-routing.js";

vi.mock("../../pi-toolkit-lib/unified-subagents/native-model-routing.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../pi-toolkit-lib/unified-subagents/native-model-routing.js")>(),
  nativeHarnessUnavailableReason: vi.fn(() => undefined),
}));

beforeEach(() => {
  vi.mocked(nativeHarnessUnavailableReason).mockReset().mockReturnValue(undefined);
});

const piModel = { provider: "anthropic", id: "parent", name: "Parent" } as any;
const ctx = (trusted = true) => ({
  cwd: "/repo",
  model: piModel,
  modelRegistry: {
    find: vi.fn(),
    getAvailable: vi.fn(() => []),
    getAll: vi.fn(() => []),
  },
  isProjectTrusted: () => trusted,
}) as any;

const config = (overrides: Partial<AgentConfig> = {}): AgentConfig => ({
  name: "worker",
  description: "Worker",
  extensions: true,
  skills: true,
  systemPrompt: "Work.",
  promptMode: "replace",
  ...overrides,
});

describe("harness resolution seam", () => {
  it("keeps custom-agent harness and model authoritative", () => {
    const result = resolveHarnessInvocation({
      ctx: ctx(),
      config: config({ harness: "codex", model: "openai/gpt-5.4" }),
      params: { harness: "pi", model: "anthropic/ignored", thinking: "high" },
      agentLabel: "Worker",
    });

    expect(result).toMatchObject({
      harness: "codex",
      model: undefined,
      modelHint: "gpt-5.4",
      trusted: true,
      thinking: "high",
      invocation: { harness: "codex", modelName: "gpt-5.4" },
    });
  });

  it("normalizes RPC aliases and strips native models from Pi resolution", () => {
    const context = ctx();
    const result = resolveHarnessInvocation({
      ctx: context,
      params: {
        harness: "codex",
        model: "openai/gpt-5.4",
        thinkingLevel: "xhigh",
        isBackground: true,
      },
      agentLabel: "RPC worker",
    });

    expect(result).toMatchObject({
      harness: "codex",
      modelHint: "gpt-5.4",
      thinking: "xhigh",
      runInBackground: true,
    });
    expect(context.modelRegistry.find).not.toHaveBeenCalled();
  });

  it("routes Agy model and effort without consulting Pi's registry", () => {
    const context = ctx();
    const result = resolveHarnessInvocation({
      ctx: context,
      params: { harness: "agy", model: "agy/gemini-3-flash", thinking: "medium" },
      agentLabel: "Agy worker",
    });

    expect(result).toMatchObject({
      harness: "agy",
      model: undefined,
      modelHint: "gemini-3-flash",
      trusted: true,
      maxTurns: undefined,
      thinking: "medium",
      invocation: { harness: "agy", modelId: "agy/gemini-3-flash" },
    });
    expect(context.modelRegistry.find).not.toHaveBeenCalled();
  });

  it("rejects unsupported native operations and forged values", () => {
    expect(() => resolveHarnessInvocation({
      ctx: ctx(), params: { harness: "codex" }, operation: "schedule", agentLabel: "worker",
    })).toThrow("does not support schedule");
    expect(() => resolveHarnessInvocation({
      ctx: ctx(false), params: { harness: "codex" }, agentLabel: "worker",
    })).toThrow("working directory to be trusted");
    expect(() => resolveHarnessInvocation({
      ctx: ctx(), params: { harness: "codex", model: piModel }, agentLabel: "worker",
    })).toThrow("native model ID string");
    expect(() => resolveHarnessInvocation({
      ctx: ctx(), params: { harness: "agy", thinking: "xhigh" }, agentLabel: "worker",
    })).toThrow("low, medium, or high");
    expect(() => resolveHarnessInvocation({
      ctx: ctx(), params: { harness: "agy", maxTurns: 2 }, agentLabel: "worker",
    })).toThrow("does not support max turns");
    expect(() => resolveHarnessInvocation({
      ctx: ctx(), params: { harness: "unknown" }, agentLabel: "worker",
    })).toThrow("Unknown subagent harness");
  });

  it("uses an available Pi Opus model without probing external agents", () => {
    const context = ctx();
    const opus = { provider: "anthropic", id: "claude-opus-4-6", name: "Claude Opus 4.6" };
    context.modelRegistry.getAvailable.mockReturnValue([opus]);
    context.modelRegistry.find.mockReturnValue(opus);
    const result = resolveHarnessInvocation({ ctx: context, params: { model: "opus" }, agentLabel: "worker" });
    expect(result).toMatchObject({ harness: "pi", model: opus });
    expect(context.modelRegistry.getAvailable).toHaveBeenCalledTimes(1);
    expect(nativeHarnessUnavailableReason).not.toHaveBeenCalled();
  });

  it.each([
    ["opus", "claude", "opus"],
    ["SONNET", "claude", "sonnet"],
    ["anthropic/claude-opus-4-6", "claude", "claude-opus-4-6"],
    ["gpt-6.1-sol", "codex", "gpt-6.1-sol"],
    ["openai/gpt-6.1-sol", "codex", "gpt-6.1-sol"],
    ["openai-codex/gpt-6.1-sol", "codex", "gpt-6.1-sol"],
    ["codex", "codex", undefined],
  ])("routes missing %s through one external adapter decision", (input, harness, modelHint) => {
    const context = ctx();
    const result = resolveHarnessInvocation({ ctx: context, params: { model: input }, agentLabel: "worker" });
    expect(result).toMatchObject({ harness, model: undefined, modelHint, trusted: true });
    expect(result.invocation.harness).toBe(harness);
    expect(result.warnings).toEqual([]);
    expect(context.modelRegistry.getAvailable).toHaveBeenCalledTimes(1);
    expect(nativeHarnessUnavailableReason).toHaveBeenCalledExactlyOnceWith(harness, context.cwd);
  });

  it("preserves explicit Pi routing instead of using external fallback", () => {
    expect(() => resolveHarnessInvocation({
      ctx: ctx(), params: { harness: "pi", model: "opus" }, agentLabel: "worker",
    })).toThrow("Model not found");
    expect(nativeHarnessUnavailableReason).not.toHaveBeenCalled();
  });

  it("keeps frontmatter Pi and model pins authoritative", () => {
    expect(() => resolveHarnessInvocation({
      ctx: ctx(), config: config({ harness: "pi" }), params: { model: "opus" }, agentLabel: "worker",
    })).toThrow("Model not found");
    const result = resolveHarnessInvocation({
      ctx: ctx(), config: config({ model: "opus" }), params: { model: "codex" }, agentLabel: "worker",
    });
    expect(result).toMatchObject({ harness: "pi", model: piModel });
    expect(nativeHarnessUnavailableReason).not.toHaveBeenCalled();
  });

  it("reports unavailable external agents instead of inheriting a different model", () => {
    vi.mocked(nativeHarnessUnavailableReason).mockReturnValue("Claude Code is not installed on PATH.");
    expect(() => resolveHarnessInvocation({ ctx: ctx(), params: { model: "opus" }, agentLabel: "worker" }))
      .toThrow('No available Pi model matched "opus". Claude Code is not installed');
    expect(nativeHarnessUnavailableReason).toHaveBeenCalledTimes(1);
  });

  it("does not infer an external harness for unknown models or other provider prefixes", () => {
    for (const model of ["unknown-model", "google/opus"]) {
      expect(() => resolveHarnessInvocation({ ctx: ctx(), params: { model }, agentLabel: "worker" }))
        .toThrow("Model not found");
    }
    expect(nativeHarnessUnavailableReason).not.toHaveBeenCalled();
  });

  it.each([
    [{ model: "opus", inherit_context: true }, "inherited parent context"],
    [{ model: "opus", isolated: true }, "hermetic isolation"],
    [{ model: "opus", isolation: "worktree" }, "worktree isolation"],
    [{ model: "codex", max_turns: 3 }, "max turns"],
  ])("enforces native capability guards for inferred %j", (params, error) => {
    expect(() => resolveHarnessInvocation({ ctx: ctx(), params, agentLabel: "worker" })).toThrow(error);
    expect(nativeHarnessUnavailableReason).not.toHaveBeenCalled();
  });

  it("enforces trust before checking external installations", () => {
    expect(() => resolveHarnessInvocation({ ctx: ctx(false), params: { model: "opus" }, agentLabel: "worker" }))
      .toThrow("working directory to be trusted");
    expect(nativeHarnessUnavailableReason).not.toHaveBeenCalled();
  });

  it.each(["resume", "schedule"] as const)("does not bypass the native %s guard", operation => {
    expect(() => resolveHarnessInvocation({ ctx: ctx(), params: { model: "opus" }, operation, agentLabel: "worker" }))
      .toThrow(`does not support ${operation}`);
  });

  it.each([
    ["claude", "opus", "opus"], ["codex", "sol", "sol"], ["codex", "astra", "astra"],
    ["codex", "gpt-6.1-sol", "gpt-6.1-sol"], ["claude", undefined, undefined],
    ["codex", undefined, undefined], ["claude", "claude", undefined], ["codex", "codex", undefined],
  ] as const)("honors explicit external %s model %s without consulting Pi", (harness, model, modelHint) => {
    const context = ctx();
    const result = resolveHarnessInvocation({ ctx: context, params: { harness, model }, agentLabel: "worker" });
    expect(result).toMatchObject({ harness, model: undefined, modelHint, trusted: true, warnings: [] });
    expect(context.modelRegistry.getAvailable).not.toHaveBeenCalled();
    expect(context.modelRegistry.find).not.toHaveBeenCalled();
    expect(nativeHarnessUnavailableReason).not.toHaveBeenCalled();
  });

  it("keeps omitted calls on Pi with the parent model", () => {
    const result = resolveHarnessInvocation({ ctx: ctx(), params: {}, agentLabel: "worker" });
    expect(result).toMatchObject({ harness: "pi", model: piModel, trusted: undefined });
  });
});
