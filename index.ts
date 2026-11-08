import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	CustomEditor,
	createEditToolDefinition,
	createFindToolDefinition,
	createGrepToolDefinition,
	createLsToolDefinition,
	createReadToolDefinition,
	createWriteToolDefinition,
	getAgentDir,
	getSettingsListTheme,
	keyHint,
	rawKeyHint,
	type ExtensionAPI,
	type ExtensionContext,
	type SessionManager,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
	Container,
	type Component,
	type SettingItem,
	SettingsList,
	Spacer,
	Text,
	matchesKey,
	getKeybindings,
	wrapTextWithAnsi,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import registerAskUserQuestion from "./pi-toolkit-lib/ask-user-question/register.js";
import registerAnalytics from "./pi-toolkit-lib/analytics/register.js";
import { registerBackgroundBash } from "./pi-toolkit-lib/background-bash.js";
import registerCompactContext from "./pi-toolkit-lib/compact-context.js";
import { installWordDeleteAlias, maintainWordDeleteAlias } from "./pi-toolkit-lib/editor-keybindings.js";
import registerGoals from "./pi-toolkit-lib/goals.js";
import registerUsage from "./pi-toolkit-lib/usage.js";
import registerAutomaticSessionTitles, { registerLiteVirtualModel } from "./pi-toolkit-lib/session-title.js";
import { liteModelSetting } from "./pi-toolkit-lib/lite-model-setting.js";
import { LITE_REASONING_LEVELS, loadToolkitSettings, saveToolkitSettings, type LiteReasoningEffort, type ToolkitSettings as Settings } from "./pi-toolkit-lib/toolkit-settings.js";
import registerSkillLoader from "./pi-toolkit-lib/skill-loader.js";
import registerToolReliability from "./pi-toolkit-lib/tool-reliability.js";
import { registerTranscriptPadding, TOOLKIT_OUTPUT_PADDING_X } from "./pi-toolkit-lib/transcript-padding.js";
import { registerUnifiedSubagents } from "./pi-toolkit-lib/unified-subagents/index.js";

const SETTINGS_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "pi-toolkit.json");
const TOOL_VIEW_KEY = "ctrl+q";
const TOOL_VIEW_KEY_LABEL = "Ctrl+Q";

type ToolDetail = "collapsed" | "expanded";
type Args = Record<string, unknown>;
type Details = Record<string, unknown> | undefined;
type RenderTheme = Parameters<NonNullable<ToolDefinition<any, any, any>["renderCall"]>>[1];
type GroupCall = {
	id: string;
	tool: string;
	args: Args;
	output: string;
	details: Details;
	partial: boolean;
	error: boolean;
	group: ToolGroup;
	shell?: Container;
};
type ToolGroup = {
	calls: GroupCall[];
	leader: Container;
	invalidate?: () => void;
	theme?: RenderTheme;
};
type CompactState = { call?: GroupCall };
type Message = ReturnType<SessionManager["buildSessionContext"]>["messages"][number];

function loadOutputPad(): number {
	try {
		return JSON.parse(readFileSync(resolve(getAgentDir(), "settings.json"), "utf8")).outputPad === 0 ? 0 : 1;
	} catch {
		return 1;
	}
}

function saveSettings(settings: Settings): void {
	saveToolkitSettings(SETTINGS_PATH, settings);
}

function display(value: unknown, fallback = "", compact = true): string {
	const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : fallback;
	return compact && text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

function subject(tool: string, args: Args, compact = true): string {
	switch (tool) {
		case "bash":
			return display(args.command, "command", compact);
		case "codemode":
			return display(args.code, "script", compact);
		case "bash_output":
		case "bash_stop":
			return display(args.job_id, "task", compact);
		case "grep":
			return `/${display(args.pattern, "", compact)}/ in ${display(args.path, ".", compact)}`;
		case "find":
			return `${display(args.pattern, "", compact)} in ${display(args.path, ".", compact)}`;
		case "ls":
			return display(args.path, ".", compact);
		default:
			return display(args.path, "", compact);
	}
}

function textContent(result: { content: Array<{ type: string; text?: string }> }): string {
	return result.content.find((item) => item.type === "text")?.text ?? "";
}

function isEmptyDisplayPart(part: { type: string; text?: string; thinking?: string }): boolean {
	return (part.type === "text" && !part.text?.trim()) || (part.type === "thinking" && !part.thinking?.trim());
}

function lineCount(text: string): number {
	return text ? text.split("\n").length : 0;
}

function editStats(diff: string): string {
	let added = 0;
	let removed = 0;
	for (const line of diff.split("\n")) {
		if (line.startsWith("+") && !line.startsWith("+++")) added++;
		if (line.startsWith("-") && !line.startsWith("---")) removed++;
	}
	return `+${added} -${removed}`;
}

function summary(tool: string, args: Args, output: string, details: Details): string {
	if (tool === "edit" && typeof details?.diff === "string") return editStats(details.diff);
	if (tool === "write" && typeof args.content === "string") return `${lineCount(args.content)} lines`;
	if (output) return `${lineCount(output)} lines`;
	return "done";
}

function expandedBody(tool: string, args: Args, output: string, details: Details): string {
	if (tool === "edit" && typeof details?.diff === "string") return details.diff;
	if (tool === "write" && typeof args.content === "string") return args.content;
	return output;
}

function colorBodyLine(tool: string, line: string, theme: RenderTheme): string {
	if (tool !== "edit") return theme.fg("toolOutput", line);
	if (line.startsWith("+")) return theme.fg("toolDiffAdded", line);
	if (line.startsWith("-")) return theme.fg("toolDiffRemoved", line);
	return theme.fg("toolDiffContext", line);
}

class ActivityText implements Component {
	readonly hasBackground: boolean;
	private readonly text: Text;
	private renderedWidth?: number;

	constructor(
		private readonly build: (width: number) => string,
		private readonly paddingX: number,
		background?: (text: string) => string,
	) {
		this.hasBackground = Boolean(background);
		this.text = new Text("", paddingX, 0, background);
	}

	render(width: number): string[] {
		const contentWidth = Math.max(1, width - this.paddingX * 2);
		if (this.renderedWidth !== contentWidth) {
			this.text.setText(this.build(contentWidth));
			this.renderedWidth = contentWidth;
		}
		return this.text.render(width);
	}

	invalidate(): void {
		this.renderedWidth = undefined;
		this.text.invalidate();
	}
}

const TOOLKIT_EDITOR_PADDING_X = 1;
type EditorArgs = ConstructorParameters<typeof CustomEditor>;
type PasteInternals = {
	handlePaste(text: string): void;
	handleBackspace(): void;
	isInPaste: boolean;
	pastes: Map<number, string>;
};
type RepeatablePaste = {
	rawContent: string;
	expandedContent: string;
	editorText: string;
	cursor: { line: number; col: number };
};
const PASTE_MARKER_AT_CURSOR = /\[paste #(\d+)(?: (?:\+\d+ lines|\d+ chars))?\]$/;

function cleanPastedText(text: string): string {
	const decoded = text.replace(/\x1b\[(\d+);5u/g, (match, code: string) => {
		const point = Number(code);
		if (point >= 97 && point <= 122) return String.fromCharCode(point - 96);
		if (point >= 65 && point <= 90) return String.fromCharCode(point - 64);
		return match;
	});
	return decoded
		.replace(/\r\n/g, "\n")
		.replace(/\r/g, "\n")
		.replace(/\t/g, "    ")
		.split("")
		.filter((character) => character === "\n" || character.charCodeAt(0) >= 32)
		.join("");
}
type ToolAction = (ctx: ExtensionContext) => void;
type ToolControls = { toggleExpanded: ToolAction; cycleCollapsed: ToolAction };

export class ToolkitEditor extends CustomEditor {
	private repeatablePaste?: RepeatablePaste;

	constructor(
		tui: EditorArgs[0],
		toolkitTheme: EditorArgs[1],
		private readonly toolkitKeybindings: EditorArgs[2],
		private readonly toggleTools?: () => void,
		private readonly cycleCollapsedTools?: () => void,
		private readonly onRepeatablePasteChange?: (visible: boolean) => void,
		private readonly customStyling = true,
		private readonly backgroundForeground?: () => void,
		private readonly hasForeground?: () => boolean,
	) {
		super(tui, toolkitTheme, toolkitKeybindings, {
			paddingX: customStyling ? TOOLKIT_EDITOR_PADDING_X : undefined,
			embedWorkingStatus: true,
		});
		const candidate = this as unknown as Partial<PasteInternals>;
		if (
			typeof candidate.handlePaste !== "function"
			|| typeof candidate.handleBackspace !== "function"
			|| typeof candidate.isInPaste !== "boolean"
			|| !(candidate.pastes instanceof Map)
		) return;
		const internals = candidate as PasteInternals;
		const defaultHandlePaste = internals.handlePaste.bind(this);
		const handlePaste = (text: string) => {
			const rawContent = cleanPastedText(text);
			const cursor = this.getCursor();
			const previous = this.repeatablePaste;
			if (
				previous
				&& rawContent === previous.rawContent
				&& this.getText() === previous.editorText
				&& cursor.line === previous.cursor.line
				&& cursor.col === previous.cursor.col
			) {
				// The built-in editor treats a paste marker as one backspace unit.
				internals.handleBackspace();
				this.insertTextAtCursor(previous.expandedContent);
				this.setRepeatablePaste(undefined);
				return;
			}

			defaultHandlePaste(text);
			const nextCursor = this.getCursor();
			const beforeCursor = this.getLines()[nextCursor.line]?.slice(0, nextCursor.col) ?? "";
			const marker = beforeCursor.match(PASTE_MARKER_AT_CURSOR);
			const expandedContent = marker ? internals.pastes.get(Number(marker[1])) : undefined;
			this.setRepeatablePaste(marker && expandedContent !== undefined
				? { rawContent, expandedContent, editorText: this.getText(), cursor: nextCursor }
				: undefined);
		};
		try {
			internals.handlePaste = handlePaste;
		} catch {
			// Upstream editor internals changed; retain Pi's default paste behavior.
		}
	}

	private setRepeatablePaste(paste: RepeatablePaste | undefined): void {
		const wasVisible = this.repeatablePaste !== undefined;
		this.repeatablePaste = paste;
		const visible = paste !== undefined;
		if (visible !== wasVisible) this.onRepeatablePasteChange?.(visible);
	}

	override setText(text: string): void {
		this.setRepeatablePaste(undefined);
		super.setText(text);
	}

	override setPaddingX(padding: number): void {
		super.setPaddingX(this.customStyling ? TOOLKIT_EDITOR_PADDING_X : padding);
	}

	override handleInput(data: string): void {
		const internals = this as unknown as PasteInternals;
		const isPasteInput = internals.isInPaste || data.includes("\x1b[200~");
		if (!isPasteInput) this.setRepeatablePaste(undefined);
		if (!isPasteInput && matchesKey(data, "ctrl+enter")) {
			if (this.disableSubmit) return;
			if (!this.getExpandedText().trim()) {
				// A submitted steering prompt may already be queued behind this work.
				// Release its waiters without submitting another (empty) message.
				if (this.hasForeground?.()) this.backgroundForeground?.();
				return;
			}
			// Use Pi's native submission primitive, not sendUserMessage or a
			// synthetic Enter (which can accept autocomplete, insert a newline,
			// or invoke a user-rebound action). It expands pastes, clears the
			// editor, and calls the host's onSubmit with attachments/routing intact.
			const native = this as unknown as { submitValue?: () => void };
			if (!this.onSubmit || typeof native.submitValue !== "function") return;
			this.backgroundForeground?.();
			native.submitValue();
			return;
		}
		if (this.cycleCollapsedTools && matchesKey(data, TOOL_VIEW_KEY)) {
			this.cycleCollapsedTools();
			return;
		}
		if (this.toggleTools && this.toolkitKeybindings.matches(data, "app.tools.expand")) {
			this.toggleTools();
			return;
		}
		super.handleInput(data);
	}
}

function registerWorkflowEditor(pi: ExtensionAPI, settings: Settings, controls?: ToolControls, backgroundForeground?: () => void, hasForeground?: () => boolean): void {
	let previousEditor: Parameters<ExtensionContext["ui"]["setEditorComponent"]>[0];
	let installed = false;
	let restoreWordDeleteAlias: (() => void) | undefined;

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		restoreWordDeleteAlias?.();
		restoreWordDeleteAlias = ctx.ui.onTerminalInput
			? maintainWordDeleteAlias(getKeybindings(), (handler) => ctx.ui.onTerminalInput(handler))
			: installWordDeleteAlias(getKeybindings());
		ensureActivityThemePatch(settings.customStyling);
		previousEditor = ctx.ui.getEditorComponent();
		ctx.ui.setEditorComponent((tui, theme, keybindings) =>
			new ToolkitEditor(
				tui,
				theme,
				keybindings,
				controls ? () => controls.toggleExpanded(ctx) : undefined,
				controls ? () => controls.cycleCollapsed(ctx) : undefined,
				(visible) => {
					ctx.ui.setWidget(
						"ptk-paste-hint",
						visible ? ["Paste the same content again to expand it inline"] : undefined,
						visible ? { placement: "belowEditor" } : undefined,
					);
				},
				settings.customStyling,
				backgroundForeground,
				hasForeground,
			));
		installed = true;
		let active = true;
		ctx.ui.setWidget("ptk-queued-send-hint", (_tui, theme) => ({
			// Read live host state on native redraws (including queue_update), not
			// input events: those run only when queued steering reaches the agent.
			// Pi exposes aggregate queue presence, not a queue-row renderer. Keep
			// this beside the native queue area rather than inside the draft editor.
			render: (width) => active && !ctx.isIdle() && ctx.hasPendingMessages() && hasForeground?.()
				? [truncateToWidth(theme.fg("dim", " Ctrl+Enter to send now"), width)]
				: [],
			invalidate() {},
			dispose() { active = false; },
		}), { placement: "aboveEditor" });
	});

	pi.on("session_shutdown", (_event, ctx) => {
		restoreWordDeleteAlias?.();
		restoreWordDeleteAlias = undefined;
		if (!installed) return;
		ctx.ui.setWidget("ptk-paste-hint", undefined);
		ctx.ui.setWidget("ptk-queued-send-hint", undefined);
		ctx.ui.setEditorComponent(previousEditor);
		installed = false;
	});
}

function registerCompactTools(
	pi: ExtensionAPI,
	settings: Settings,
	backgroundBash: ReturnType<typeof registerBackgroundBash>,
): ToolControls {
	const cwd = process.cwd();
	let outputPad = settings.customStyling ? TOOLKIT_OUTPUT_PADDING_X : loadOutputPad();
	type GroupRenderers = Pick<ToolDefinition<any, any, CompactState>, "renderShell" | "renderCall" | "renderResult">;
	// Rendering-only overrides preserve native execution, schemas, and tool exposure.
	const supported = new Set(["read", "bash", "bash_output", "bash_stop", "edit", "write", "grep", "find", "ls", "codemode"]);
	const calls = new Map<string, GroupCall>();
	const groups = new Map<string, ToolGroup>();
	const shells = new Map<string, Container>();
	let replaySeed: Map<string, GroupCall> | undefined;
	let continuationId: string | undefined;
	let detail: ToolDetail = "collapsed";

	const syncShells = (group: ToolGroup): void => {
		for (const call of group.calls) call.shell?.clear();
		const leaderCall = group.calls.find((call) => call.shell);
		if (leaderCall?.shell) leaderCall.shell.addChild(group.leader);
	};

	const paint = (group: ToolGroup, theme = group.theme): void => {
		if (!theme) return;
		group.theme = theme;
		group.leader.clear();
		const counts = new Map<string, number>();
		for (const call of group.calls) counts.set(call.tool, (counts.get(call.tool) ?? 0) + 1);
		const countText = [...counts].map(([name, count]) => `${count} ${name}`).join(" · ");
		const running = group.calls.some((call) => call.partial);
		const viewHint = detail === "collapsed" ? ` · ${rawKeyHint(TOOL_VIEW_KEY, "view")}` : "";
		const hint = theme.fg("dim", ` · ${keyHint("app.tools.expand", detail === "collapsed" ? "expand" : "collapse")}${viewHint}`);
		const status = (call: GroupCall): string => call.partial
			? theme.fg("warning", " …")
			: call.error
				? theme.fg("error", " failed")
				: theme.fg("success", ` ${summary(call.tool, call.args, call.output, call.details)}`);
		const renderActivity = (call: GroupCall, index: number, width: number): string => {
			const callHint = index === group.calls.length - 1 ? hint : "";
			const heading = `${theme.fg("toolTitle", call.tool)} ${theme.fg("accent", subject(call.tool, call.args, false))}${status(call)}${callHint}`;
			const headingLines = wrapTextWithAnsi(heading, Math.max(1, width - 2));
			// Branches align with the parent; only "└ " separates their content.
			const lines = headingLines.map((line, lineIndex) => `${lineIndex === 0 ? (settings.customStyling ? "• " : "") : "│ "}${line}`);
			if (running || call.partial) return lines.join("\n");
			const body = expandedBody(call.tool, call.args, call.output, call.details);
			if (!body) return lines.join("\n");
			let firstOutputLine = true;
			for (const bodyLine of body.split("\n")) {
				const wrapped = wrapTextWithAnsi(colorBodyLine(call.tool, bodyLine, theme), Math.max(1, width - 2));
				for (const line of wrapped) {
					lines.push(`${firstOutputLine ? "└ " : "  "}${line}`);
					firstOutputLine = false;
				}
			}
			return lines.join("\n");
		};

		if (detail === "collapsed") {
			group.leader.addChild(new ActivityText((width) => {
				const lines = [`${theme.fg("toolTitle", theme.bold(`${settings.customStyling ? "• " : ""}tools ${countText}`))}${hint}`];
				if (settings.toolView === "list") {
					for (const [index, call] of group.calls.entries()) {
						const branch = index === group.calls.length - 1 ? "└" : "├";
						const heading = `${theme.fg("toolTitle", call.tool)} ${theme.fg("accent", subject(call.tool, call.args))}${status(call)}`;
						const wrapped = wrapTextWithAnsi(heading, Math.max(1, width - 2));
						lines.push(`${branch} ${wrapped[0] ?? ""}`);
						for (const line of wrapped.slice(1)) lines.push(`│ ${line}`);
					}
				}
				return lines.join("\n");
			}, outputPad));
			return;
		}

		for (const [index, call] of group.calls.entries()) {
			if (index > 0) group.leader.addChild(new Spacer(1));
			const background = call.partial ? "toolPendingBg" : call.error ? "toolErrorBg" : "toolSuccessBg";
			group.leader.addChild(new ActivityText(
				(width) => renderActivity(call, index, width),
				outputPad,
				(text) => theme.bg(background, text),
			));
		}
	};

	const makeGroup = (specs: Array<{ id: string; tool: string; args: Args }>, previous?: ToolGroup): void => {
		if (specs.length === 0) return;
		const specIds = new Set(specs.map((spec) => spec.id));
		const mapped = groups.get(specs[0].id) ?? calls.get(specs[0].id)?.group;
		let group = previous ?? mapped;
		if (!previous && group?.calls.some((call) => !specIds.has(call.id))) group = undefined;
		if (!group) group = {
			calls: [],
			leader: new Container(),
		};
		groups.set(specs[0].id, group);
		const next: GroupCall[] = [];
		const displaced = new Set<ToolGroup>();
		for (const spec of specs) {
			let call = calls.get(spec.id);
			if (!call) {
				const seed = replaySeed?.get(spec.id);
				call = {
					...spec,
					output: seed?.output ?? "",
					details: seed?.details,
					partial: seed?.partial ?? true,
					error: seed?.error ?? false,
					group,
					shell: shells.get(spec.id),
				};
				calls.set(spec.id, call);
			} else if (call.group !== group) {
				displaced.add(call.group);
			}
			call.tool = spec.tool;
			call.args = spec.args;
			call.group = group;
			next.push(call);
		}
		const ids = new Set(next.map((call) => call.id));
		group.calls = previous ? [...group.calls.filter((call) => !ids.has(call.id)), ...next] : next;
		for (const stale of displaced) {
			stale.calls = stale.calls.filter((call) => call.group === stale);
			syncShells(stale);
			stale.invalidate?.();
			if (stale.calls.length === 0) {
				for (const [id, candidate] of groups) if (candidate === stale) groups.delete(id);
			}
		}
		syncShells(group);
		paint(group);
	};

	const rebuildFromMessages = (messages: Message[]): void => {
		const results = new Map(
			messages
				.filter((message) => message.role === "toolResult")
				.map((message) => [message.toolCallId, message]),
		);
		const seeded = new Map<string, GroupCall>();
		for (const message of messages) {
			if (message.role !== "assistant") continue;
			for (const part of message.content) {
				if (part.type !== "toolCall" || !supported.has(part.name)) continue;
				const result = results.get(part.id);
				seeded.set(part.id, {
					id: part.id,
					tool: part.name,
					args: part.arguments as Args,
					output: result ? textContent(result) : "",
					details: result?.details as Details,
					partial: !result,
					error: result?.isError ?? false,
					group: undefined as unknown as ToolGroup,
				});
			}
		}
		calls.clear();
		groups.clear();
		continuationId = undefined;
		replaySeed = seeded;
		let previous: ToolGroup | undefined;
		for (const message of messages) {
			if (message.role === "toolResult") continue;
			if (message.role !== "assistant") {
				previous = undefined;
				continue;
			}
			let run: Array<{ id: string; tool: string; args: Args }> = [];
			const flush = () => {
				makeGroup(run, previous);
				if (run.length > 0) previous = calls.get(run.at(-1)!.id)?.group;
				run = [];
			};
			for (const part of message.content) {
				if (part.type === "toolCall" && supported.has(part.name)) {
					run.push({ id: part.id, tool: part.name, args: part.arguments as Args });
				} else if (!isEmptyDisplayPart(part)) {
					flush();
					previous = undefined;
				}
			}
			flush();
		}
		replaySeed = undefined;
	};

	pi.on("session_start", (_event, ctx) => {
		detail = ctx.ui.getToolsExpanded() ? "expanded" : "collapsed";
		rebuildFromMessages((ctx.sessionManager as SessionManager).buildSessionContext().messages);
	});

	pi.on("session_tree", (_event, ctx) => {
		rebuildFromMessages((ctx.sessionManager as SessionManager).buildSessionContext().messages);
	});

	pi.on("session_compact", (_event, ctx) => {
		rebuildFromMessages((ctx.sessionManager as SessionManager).buildSessionContext().messages);
	});

	pi.on("message_update", (event) => {
		if (event.message.role !== "assistant") return;
		let previous = continuationId ? calls.get(continuationId)?.group : undefined;
		let run: Array<{ id: string; tool: string; args: Args }> = [];
		const flush = () => {
			makeGroup(run, previous);
			previous = undefined;
			run = [];
		};
		for (const part of event.message.content) {
			if (part.type === "toolCall" && supported.has(part.name)) {
				run.push({ id: part.id, tool: part.name, args: part.arguments as Args });
			} else if (!isEmptyDisplayPart(part)) {
				if (run.length > 0) flush();
				previous = undefined;
			}
		}
		flush();
	});

	pi.on("message_end", (event) => {
		if (event.message.role === "toolResult") return;
		if (event.message.role !== "assistant") {
			continuationId = undefined;
			return;
		}
		const last = event.message.content.findLast((part) => !isEmptyDisplayPart(part));
		continuationId = last?.type === "toolCall" && supported.has(last.name) ? last.id : undefined;
	});

	const toolDefinitions = [
		createReadToolDefinition(cwd),
		backgroundBash,
		...backgroundBash.taskTools,
		createEditToolDefinition(cwd),
		createWriteToolDefinition(cwd),
		createGrepToolDefinition(cwd),
		createFindToolDefinition(cwd),
		createLsToolDefinition(cwd),
	];

	const renderersFor = (toolName: string): GroupRenderers => ({
		renderShell: "self",
		renderCall(args, theme, context) {
			const nativePadding = context.outputPad;
			if (!settings.customStyling && nativePadding !== undefined) outputPad = nativePadding;
			const callArgs = args as Args;
			detail = context.expanded ? "expanded" : "collapsed";
			let call = calls.get(context.toolCallId);
			if (!call) {
				makeGroup([{ id: context.toolCallId, tool: toolName, args: callArgs }]);
				call = calls.get(context.toolCallId)!;
			}
			call.args = callArgs;
			context.state.call = call;
			const shell = context.lastComponent instanceof Container ? context.lastComponent : new Container();
			shells.set(call.id, shell);
			call.shell = shell;
			const group = call.group;
			group.theme = theme;
			if (group.calls[0] === call) group.invalidate = context.invalidate;
			syncShells(group);
			paint(group, theme);
			if (group.calls[0] !== call) group.invalidate?.();
			return shell;
		},
		renderResult(result, { isPartial }, theme, context) {
			const nativePadding = context.outputPad;
			if (!settings.customStyling && nativePadding !== undefined) outputPad = nativePadding;
			detail = context.expanded ? "expanded" : "collapsed";
			const call = context.state.call ?? calls.get(context.toolCallId);
			if (call) {
				call.args = context.args as Args;
				call.output = textContent(result);
				call.details = result.details as Details;
				call.partial = isPartial;
				call.error = context.isError;
				paint(call.group, theme);
				if (call.group.calls[0] !== call) call.group.invalidate?.();
			}
			const shell = context.lastComponent instanceof Container ? context.lastComponent : new Container();
			shell.clear();
			return shell;
		},
	});

	for (const original of toolDefinitions) {
		const tool = original as ToolDefinition<any, any, CompactState>;
		pi.registerTool({ ...tool, ...renderersFor(tool.name) });
	}
	const codemodeRenderers = renderersFor("codemode");
	pi.registerToolRenderer((name, next) => name === "codemode" ? codemodeRenderers : next());

	const repaint = (): void => {
		for (const group of groups.values()) {
			paint(group);
			group.invalidate?.();
		}
	};

	return {
		toggleExpanded(ctx) {
			detail = ctx.ui.getToolsExpanded() ? "collapsed" : "expanded";
			ctx.ui.setToolsExpanded(detail === "expanded");
			repaint();
		},
		cycleCollapsed(ctx) {
			// A layout shortcut must work from expanded output too, not silently ignore it.
			detail = "collapsed";
			if (ctx.ui.getToolsExpanded()) ctx.ui.setToolsExpanded(false);
			settings.toolView = settings.toolView === "one line" ? "list" : "one line";
			saveSettings(settings);
			ctx.ui.notify(`Tool output: collapsed - ${settings.toolView}`, "info");
			repaint();
		},
	};
}

const PI_THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");
const TOOLKIT_THEME_PATCH_KEY = Symbol.for("pi-toolkit:activity-theme-patch");
type ActivityThemePatch = { enabled: boolean; pendingTranscriptMarker?: string; bypassThinkingItalic: boolean };
type PatchableTheme = {
	fg?: (color: string, text: string) => string;
	italic?: (text: string) => string;
	[key: symbol]: unknown;
};
const separatedFinalBlocks = new Set<string>();
let hasVisibleActivity = false;

function isStatusRender(): boolean {
	return new Error().stack?.split("\n").some((line) => /\bshowStatus \(/.test(line)) ?? false;
}

function ensureActivityThemePatch(enabled?: boolean): ActivityThemePatch | undefined {
	const activeTheme = (globalThis as unknown as Record<symbol, unknown>)[PI_THEME_KEY] as PatchableTheme | undefined;
	if (!activeTheme || typeof activeTheme.fg !== "function") return undefined;
	const existing = activeTheme[TOOLKIT_THEME_PATCH_KEY] as ActivityThemePatch | undefined;
	if (existing) {
		if (enabled !== undefined) {
			existing.enabled = enabled;
			existing.pendingTranscriptMarker = undefined;
			existing.bypassThinkingItalic = false;
		}
		return existing;
	}

	const state: ActivityThemePatch = { enabled: enabled ?? true, bypassThinkingItalic: false };
	const originalFg = activeTheme.fg.bind(activeTheme);
	const originalItalic = activeTheme.italic?.bind(activeTheme);
	activeTheme.fg = (color, text) => {
		if (!state.enabled) return originalFg(color, text);
		if (color === "mdListBullet" && text === "- " && state.pendingTranscriptMarker) {
			const selected = state.pendingTranscriptMarker;
			state.pendingTranscriptMarker = undefined;
			return originalFg(selected === "◦" ? "dim" : color, `${selected} `);
		}
		if (color === "thinkingText") {
			state.bypassThinkingItalic = true;
			return originalFg("dim", text);
		}
		if (
			color === "error"
			&& /^(?:Operation aborted|Aborted after \d+ retry attempt|Response was truncated before completion\.|Error:)/.test(text)
		) return originalFg(color, `× ${text}`);
		if (color === "dim" && isStatusRender()) return originalFg(color, ` ${text}`);
		return originalFg(color, text);
	};
	if (originalItalic) {
		activeTheme.italic = (text) => {
			if (!state.enabled || !state.bypassThinkingItalic) return originalItalic(text);
			state.bypassThinkingItalic = false;
			return text;
		};
	}
	activeTheme[TOOLKIT_THEME_PATCH_KEY] = state;
	return state;
}

function primeTranscriptMarker(marker: string): void {
	const state = ensureActivityThemePatch();
	if (state) state.pendingTranscriptMarker = marker;
}

function finalSeparator(width: number): string {
	const line = "─".repeat(Math.max(1, Math.floor(width)));
	const activeTheme = (globalThis as unknown as Record<symbol, unknown>)[PI_THEME_KEY] as {
		fg?: (color: string, text: string) => string;
	} | undefined;
	return activeTheme?.fg?.("dim", line) ?? line;
}

function markMarkdown(markdown: string, marker: string): string {
	// A one-item Markdown list supplies a native two-column hanging indent for wrapped lines and nested blocks.
	primeTranscriptMarker(marker);
	return markdown
		.split("\n")
		.map((line, index) => `${index === 0 ? "- " : "  "}${line}`)
		.join("\n");
}

function compactThinkingSummaries(markdown: string): string {
	return markdown
		.replace(/(\*\*[^\n]+\*\*)\n{2,}(?=\*\*[^\n]+\*\*(?:\n|$))/g, "$1  \n")
		.replace(/\*\*([^\n]+)\*\*/g, "$1");
}

function finalTextBlocks(message: Message): string[] {
	if (
		message.role !== "assistant"
		|| message.content.some((part) => part.type === "toolCall")
		|| message.stopReason === "aborted"
		|| message.stopReason === "error"
		|| message.stopReason === "length"
	) return [];
	return message.content
		.flatMap((part) => part.type === "text" && part.text.trim() ? [part.text.trim()] : [])
		.slice(0, 1);
}

function trackVisibleActivity(message: Message): void {
	if (message.role === "user") {
		hasVisibleActivity = false;
		return;
	}
	const finalBlocks = finalTextBlocks(message);
	if (finalBlocks.length > 0) {
		const hasThinking = message.role === "assistant"
			&& message.content.some((part) => part.type === "thinking" && part.thinking.trim());
		for (const text of finalBlocks) {
			if (hasVisibleActivity || hasThinking) separatedFinalBlocks.add(text);
			else separatedFinalBlocks.delete(text);
		}
		hasVisibleActivity = false;
		return;
	}
	if (message.role === "assistant") {
		hasVisibleActivity ||= message.content.some((part) =>
			(part.type === "text" && Boolean(part.text.trim()))
			|| (part.type === "thinking" && Boolean(part.thinking.trim()))
			|| part.type === "toolCall");
	} else if (message.role === "toolResult") {
		hasVisibleActivity = true;
	}
}

function registerFinalResponseTracking(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		separatedFinalBlocks.clear();
		hasVisibleActivity = false;
		for (const message of (ctx.sessionManager as SessionManager).buildSessionContext().messages) trackVisibleActivity(message);
	});
	pi.on("message_end", (event) => trackVisibleActivity(event.message));
}

function registerTranscriptMarkers(pi: ExtensionAPI, settings: Settings): void {
	pi.registerMarkdownTransformer((markdown, context) => {
		if (!settings.customStyling) return markdown;
		if (context.messageType === "user") return markMarkdown(markdown, "›");
		if (context.messageType === "assistant-thinking") return markMarkdown(compactThinkingSummaries(markdown), "◦");
		if (context.messageType === "assistant") {
			const marked = markMarkdown(markdown, "•");
			return separatedFinalBlocks.has(markdown.trim()) ? `${finalSeparator(context.availableWidth)}\n\n${marked}` : marked;
		}
		return markdown;
	});
}

export default function piToolkit(pi: ExtensionAPI): void {
	registerToolReliability(pi);
	registerAskUserQuestion(pi);
	registerCompactContext(pi);
	registerUsage(pi);
	const settings = loadToolkitSettings(SETTINGS_PATH);
	registerTranscriptPadding(pi, settings.customStyling);
	registerTranscriptMarkers(pi, settings);
	const litePreference = () => settings.liteModel;
	const backgroundBash = registerBackgroundBash(pi, undefined, undefined, litePreference);
	const toolControls = settings.compactTools ? registerCompactTools(pi, settings, backgroundBash) : undefined;
	if (!settings.compactTools) pi.registerTool(backgroundBash);
	let subagents: ReturnType<typeof registerUnifiedSubagents>;
	registerWorkflowEditor(pi, settings, toolControls, () => {
		while (backgroundBash.backgroundForeground()) { /* release every foreground waiter */ }
		while (subagents?.backgroundForeground()) { /* keep all agent runs alive */ }
	}, () => backgroundBash.hasForeground() || Boolean(subagents?.hasForeground()));
	registerFinalResponseTracking(pi);
	registerLiteVirtualModel(pi, litePreference, () => settings.liteReasoning);
	if (settings.dollarSkills) registerSkillLoader(pi);
	if (settings.autoSessionTitles) registerAutomaticSessionTitles(pi, litePreference);
	subagents = registerUnifiedSubagents(pi, backgroundBash.taskController, settings.customStyling);
	registerGoals(pi);
	registerAnalytics(pi);

	pi.registerCommand("ptk", {
		description: "Configure Pi Toolkit workflow features and Lite model",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/ptk requires TUI mode", "error");
				return;
			}
			let changed = false;
			const items: SettingItem[] = [
				liteModelSetting(ctx.modelRegistry.getAvailable(), settings.liteModel),
				{
					id: "liteReasoning",
					label: "Lite reasoning effort",
					description: "Default effort for ptk/lite metadata calls. Explicit Pi/subagent thinking selections take precedence.",
					currentValue: settings.liteReasoning,
					values: [...LITE_REASONING_LEVELS],
				},
				{
					id: "autoSessionTitles",
					label: "Automatic session titles",
					description: "Names the session after each completed turn using an available lightweight model. A manual /name is never overwritten.",
					currentValue: settings.autoSessionTitles ? "on" : "off",
					values: ["on", "off"],
				},
				{
					id: "compactTools",
					label: "Compact tools",
					description: `Groups consecutive read, bash, edit, write, grep, find, and ls calls. Use Ctrl+O to expand and ${TOOL_VIEW_KEY_LABEL} to change the collapsed layout.`,
					currentValue: settings.compactTools ? "on" : "off",
					values: ["on", "off"],
				},
				{
					id: "customStyling",
					label: "Custom input/output styling",
					description: "Uses PTK padding for input and the entire transcript, with output prefixes, gutters, and separators. Turn off to use Pi's native input/output padding; editor shortcuts and tool grouping stay enabled.",
					currentValue: settings.customStyling ? "on" : "off",
					values: ["on", "off"],
				},
				{
					id: "dollarSkills",
					label: "Dollar skills",
					description: "Lets a line such as $ponytail $tdd activate those skills and start a turn, with fuzzy $ autocomplete.",
					currentValue: settings.dollarSkills ? "on" : "off",
					values: ["on", "off"],
				},
			];
			await ctx.ui.custom((tui, theme, _kb, done) => {
				const container = new Container();
				container.addChild(new Text(theme.fg("accent", theme.bold("Pi Toolkit Settings")), 1, 1));
				const list = new SettingsList(
					items,
					items.length + 2,
					getSettingsListTheme(),
					(id, value) => {
						if (id === "liteModel") {
							settings.liteModel = value === "Auto" ? undefined : value;
							list.updateValue(id, liteModelSetting(ctx.modelRegistry.getAvailable(), settings.liteModel).currentValue);
						} else if (id === "liteReasoning") settings.liteReasoning = value as LiteReasoningEffort;
						else settings[id as "autoSessionTitles" | "compactTools" | "dollarSkills" | "customStyling"] = value === "on";
						saveSettings(settings);
						changed = true;
					},
					() => done(undefined),
				);
				container.addChild(list);
				return {
					render: (width: number) => container.render(width),
					invalidate: () => container.invalidate(),
					handleInput: (data: string) => { list.handleInput?.(data); tui.requestRender(); },
				};
			});
			if (changed) await ctx.reload();
		},
	});
}
