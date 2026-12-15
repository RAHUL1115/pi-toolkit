import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveClaudeExecutable } from "../../pi-toolkit-lib/unified-subagents/backends/claude.js";
import { resolveCodexAdapter } from "../../pi-toolkit-lib/unified-subagents/backends/codex.js";
import { inferNativeModel, nativeHarnessUnavailableReason, resolveBundledCodexExecutable } from "../../pi-toolkit-lib/unified-subagents/native-model-routing.js";

vi.mock("../../pi-toolkit-lib/unified-subagents/backends/claude.js", () => ({ resolveClaudeExecutable: vi.fn() }));
vi.mock("../../pi-toolkit-lib/unified-subagents/backends/codex.js", () => ({ resolveCodexAdapter: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CODEX_PATH", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("native model routing", () => {
  it.each([
    [" Opus ", "claude", "opus"],
    ["sonnet", "claude", "sonnet"],
    ["haiku", "claude", "haiku"],
    ["claude", "claude", undefined],
    ["anthropic/opus", "claude", "opus"],
    ["claude-sonnet-4-6", "claude", "claude-sonnet-4-6"],
    ["openai/gpt-5.3-codex", "codex", "gpt-5.3-codex"],
    ["openai-codex/gpt-6.1-sol", "codex", "gpt-6.1-sol"],
    ["gpt-6.1-sol[xhigh]", "codex", "gpt-6.1-sol[xhigh]"],
    ["codex", "codex", undefined],
    ["sol", "codex", "sol"],
    ["astra", "codex", "astra"],
    ["sol 6.1", "codex", "sol 6.1"],
    ["openai/astra", "codex", "astra"],
  ])("recognizes %s without consulting a model service", (input, harness, modelHint) => {
    expect(inferNativeModel(input)).toEqual({ harness, modelHint });
  });

  it.each(["unknown", "claude-misspelled", "google/opus", "anthropic/gpt-5", "openai/opus", "anthropic/", "gpt-", ""])(
    "leaves %s unresolved", input => expect(inferNativeModel(input)).toBeUndefined(),
  );

  it("checks Claude installation without reading credentials or invoking the CLI", () => {
    expect(nativeHarnessUnavailableReason("claude")).toContain("not installed");
    vi.mocked(resolveClaudeExecutable).mockReturnValue("/bin/claude");
    expect(nativeHarnessUnavailableReason("claude")).toBeUndefined();
  });

  it.each([false, true])("checks the actual Codex binary (optional platform package: %s)", optionalPackage => {
    const root = mkdtempSync(join(tmpdir(), "codex-install-"));
    try {
      const launcher = join(root, "bin", "codex.js");
      mkdirSync(join(root, "bin"));
      writeFileSync(launcher, "");
      const vendor = optionalPackage
        ? join(root, "node_modules", "@openai", "codex-darwin-arm64", "vendor")
        : join(root, "vendor");
      mkdirSync(vendor, { recursive: true });
      if (optionalPackage) writeFileSync(join(vendor, "..", "package.json"), '{"name":"@openai/codex-darwin-arm64"}');
      expect(() => resolveBundledCodexExecutable(launcher, "darwin", "arm64")).toThrow();
      const executable = join(vendor, "aarch64-apple-darwin", "bin", "codex");
      mkdirSync(join(executable, ".."), { recursive: true });
      writeFileSync(executable, "", { mode: 0o755 });
      expect(realpathSync(resolveBundledCodexExecutable(launcher, "darwin", "arm64"))).toBe(realpathSync(executable));
      if (process.platform !== "win32") {
        chmodSync(executable, 0o644);
        expect(() => resolveBundledCodexExecutable(launcher, "darwin", "arm64")).toThrow();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["absolute", "relative", "PATH", "empty PATH entry"])("checks a %s CODEX_PATH override instead of bundled Codex", kind => {
    const root = mkdtempSync(join(tmpdir(), "codex-override-"));
    try {
      const name = process.platform === "win32" ? "custom.exe" : "custom";
      const executable = join(root, "bin", name);
      mkdirSync(join(root, "bin"));
      vi.mocked(resolveCodexAdapter).mockReturnValue(join(root, "adapter.js"));
      const cwd = kind === "empty PATH entry" ? join(root, "bin") : root;
      vi.stubEnv("PATH", kind === "empty PATH entry" ? `${delimiter}${join(root, "missing")}` : join(root, "bin"));
      vi.stubEnv("CODEX_PATH", kind === "absolute" ? executable : kind === "relative" ? `./bin/${name}` : name);
      expect(nativeHarnessUnavailableReason("codex", cwd)).toContain("CODEX_PATH");
      writeFileSync(executable, "", { mode: 0o755 });
      expect(nativeHarnessUnavailableReason("codex", cwd)).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects unsupported Codex architectures without spawning", () => {
    expect(() => resolveBundledCodexExecutable("/codex/bin/codex.js", "linux", "ppc64"))
      .toThrow("Unsupported Codex platform");
  });

  it("surfaces missing Codex adapter dependencies", () => {
    vi.mocked(resolveCodexAdapter).mockImplementation(() => { throw new Error("adapter missing"); });
    expect(nativeHarnessUnavailableReason("codex")).toContain("adapter missing");
  });
});
