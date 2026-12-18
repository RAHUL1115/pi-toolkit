# Economical reading policy

Toolkit adds concise, always-on reading instructions to the system prompt. There is no economy mode, `/economy` command, toggle, smaller read cap, or mode-specific statistics. Pi's native read arguments, results, structured output, errors, images and truncation limits remain unchanged, including reads called through codemode.

## System guidance

The source of truth is `pi-toolkit-lib/unified-subagents/reading-policy.ts`. The guidance asks agents to:

- Discover paths and search first; for narrow questions, read targeted `offset`/`limit` ranges.
- Reuse existing evidence and avoid repeating delegated research.
- Use the reserved `bulk-reader` for large or multi-file investigations when useful, with explicit paths and a precise question. Request file:line references, short quotes and unread areas or uncertainty.
- Read source chunks directly when exact text is needed for edits or verification. Reader findings are analysis, not exact source.
- Follow actual native truncation/continuation notices and continue as needed. Notices are tool metadata, not source text for quotes or patches.
- Put correctness and full-file requirements first: read every required range when a task or skill requires a complete exact document. A prefix or summary does not establish full coverage.

Normal sessions use the named `pi-toolkit-reading-policy` system-prompt section, preserving Pi's structured replay and incremental tool/loadout updates. If another extension forces an opaque prompt, Toolkit appends the guidance once without discarding existing instructions. Both user and custom-message turns receive it. Extension-loading child sessions receive the guidance without recursively registering subagent managers. Isolated children without Toolkit extensions, including the bulk reader, use their own profile instructions; external harnesses are not configured by this hook.

This is model guidance, not a filesystem security sandbox, output filter, or guarantee that an LLM will always read optimally. No arguments or codemode source are rewritten, and agents are not launched automatically.

## Independent bulk-reader boundary

The reserved `bulk-reader` profile remains available without a mode switch. It uses `ptk/lite` with low thinking, a fresh context, `read`/`grep`/`find`/`ls` only, no extensions, skills or nested agents. Missing light models fail rather than silently using the parent model. Custom agent files cannot override its read-only policy.

Parent-facing findings, verbose retrieval and failure text retain the independent **8 KiB bulk-result boundary**. Overflow is written to a local temporary artifact, readable in ranges; the complete conversation remains in the agent UI and persisted session. Temporary artifacts are not automatically deleted by this extension. This boundary does not change native read results in either parent or child sessions. Normal agent usage accounting is unchanged; there is no separate economy usage counter.

## Separate upstream serialization issue

Nested rejected Errors can still appear as `reason: {}` in codemode output. This is tracked at [earendil-works/pi#10650](https://github.com/earendil-works/pi/issues/10650); Toolkit does not rewrite JavaScript or patch frozen globals to work around it. Explicitly include `reason.message` when displaying rejected `Promise.allSettled` results.

Run `/reload` to activate local changes after finishing or intentionally stopping active background tasks.
