import { accessSync, constants } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join, resolve } from "node:path";
import { resolveClaudeExecutable } from "./backends/claude.js";
import { resolveCodexAdapter } from "./backends/codex.js";

export type InferredNativeHarness = "claude" | "codex";

/** Recognize model families, not arbitrary words or third-party provider names. */
export function inferNativeModel(input: string): { harness: InferredNativeHarness; modelHint?: string } | undefined {
  const normalized = input.trim().toLowerCase();
  const slash = normalized.indexOf("/");
  const provider = slash === -1 ? undefined : normalized.slice(0, slash);
  const model = slash === -1 ? normalized : normalized.slice(slash + 1);

  if ((!provider || provider === "anthropic") && /^(?:claude|opus|sonnet|haiku)$/.test(model)) {
    return { harness: "claude", modelHint: model === "claude" ? undefined : model };
  }
  if ((!provider || provider === "anthropic") && /^claude-(?:opus|sonnet|haiku)-\d[\w.-]*$/.test(model)) {
    return { harness: "claude", modelHint: model };
  }
  if (!provider || provider === "openai" || provider === "openai-codex") {
    if (model === "codex") return { harness: "codex" };
    if (/^(?:sol|astra)(?:[\s-]+\d+(?:\.\d+)*)?$/.test(model)) return { harness: "codex", modelHint: model };
    if (/^gpt-\d[\w.-]*(?:\[(?:low|medium|high|xhigh|max|ultra)\])?$/.test(model)) {
      return { harness: "codex", modelHint: model };
    }
  }
  return undefined;
}

/** Follow the pinned Codex launcher's optional-package/vendor layout without executing it. */
export function resolveBundledCodexExecutable(
  launcher: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  const cpu = arch === "x64" ? "x86_64" : arch === "arm64" ? "aarch64" : undefined;
  const os = platform === "linux" || platform === "android" ? "unknown-linux-musl"
    : platform === "darwin" ? "apple-darwin" : platform === "win32" ? "pc-windows-msvc" : undefined;
  if (!cpu || !os) throw new Error(`Unsupported Codex platform: ${platform} (${arch})`);
  const target = `${cpu}-${os}`;
  const packageName = `@openai/codex-${platform === "android" ? "linux" : platform}-${arch}`;
  let vendorRoot: string;
  try {
    vendorRoot = join(dirname(createRequire(launcher).resolve(`${packageName}/package.json`)), "vendor");
  } catch {
    vendorRoot = join(dirname(launcher), "..", "vendor");
  }
  const executable = join(vendorRoot, target, "bin", platform === "win32" ? "codex.exe" : "codex");
  accessSync(executable, platform === "win32" ? constants.F_OK : constants.X_OK);
  return executable;
}

/** ACP honors CODEX_PATH before using its bundled dependency. */
function checkCodexOverride(command: string, cwd: string): void {
  const candidates = /[/\\\\]/.test(command)
    ? [resolve(cwd, command)]
    : (process.env.PATH ?? "").split(delimiter).flatMap(directory => {
        const names = process.platform === "win32" ? [command, `${command}.exe`, `${command}.cmd`, `${command}.bat`] : [command];
        return names.map(name => resolve(cwd, directory, name));
      });
  for (const candidate of candidates) {
    try {
      accessSync(candidate, process.platform === "win32" ? constants.F_OK : constants.X_OK);
      return;
    } catch { /* Try the next PATH entry. */ }
  }
  throw new Error("CODEX_PATH does not identify an available Codex executable.");
}

/** Installation check only: authentication and model access are checked by the native agent. */
export function nativeHarnessUnavailableReason(harness: InferredNativeHarness, cwd = process.cwd()): string | undefined {
  if (harness === "claude") {
    return resolveClaudeExecutable()
      ? undefined
      : "Claude Code is not installed on PATH. Install Claude Code and sign in through its official flow, or configure a matching Pi model.";
  }
  try {
    // ACP uses CODEX_PATH when set; otherwise it launches its own Codex dependency.
    const adapter = resolveCodexAdapter();
    if (process.env.CODEX_PATH) {
      checkCodexOverride(process.env.CODEX_PATH, cwd);
      return undefined;
    }
    const executable = createRequire(adapter).resolve("@openai/codex/bin/codex.js");
    accessSync(executable, constants.R_OK);
    resolveBundledCodexExecutable(executable);
    return undefined;
  } catch (error) {
    return `Codex ACP or its bundled Codex installation is unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export const MODEL_ROUTING_GUIDANCE = 'For a model-only request such as "ask Opus" or "ask Sonnet", call Agent with a self-contained task and model: "opus" or "sonnet", leaving harness unset. The resolver checks Pi\'s available model catalog first; if no model matches, recognized Claude/GPT/Codex requests use an installed external Claude Code/Codex adapter. Explicit harness choices and agent-file harness/model pins remain authoritative. External adapters run their own agent loops and tools; they are not Pi model providers. If the user explicitly says "use Claude", "ask Claude", "through Claude", or Claude Code, set harness: "claude"; e.g. "use Claude, ask Opus" means harness: "claude", model: "opus". "Use Codex", "ask Codex", "Codex Astra", and "Codex Sol" force harness: "codex", bypassing Pi lookup. "Ask Claude" or "ask Codex" without a model means select that external harness and omit model, using its native configured default; do not inject the parent Pi model or a light-model default. For Codex model: "sol" or "astra", the adapter selects the newest standard family version from its own session catalog. Preserve every user-specified version: e.g. "Codex Sol 6.1" means model: "gpt-6.1-sol"; explicit versions must never be upgraded or substituted.';

export const MODEL_PARAMETER_DESCRIPTION = 'Optional model override: provider/modelId or fuzzy name (e.g. "opus", "sonnet", "gpt-6.1-sol"). With no explicit harness, caller-supplied models try Pi\'s available catalog first, then recognized Claude/GPT/Codex requests fall back to an installed external agent. Codex aliases "sol"/"astra" select the newest standard family in Codex\'s own catalog; "sol 6.1" or an exact native ID preserves that version and fails if unavailable. "codex" selects the Codex default if no Pi model matches. Omit to use the agent type\'s default.';
