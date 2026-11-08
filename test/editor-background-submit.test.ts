import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS, getKeybindings, setKeybindings } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Isolate root wiring, but exercise the real CustomEditor/Editor submission.
const wiring = vi.hoisted(() => ({ bash: vi.fn(), agents: vi.fn(), bashRunning: false, agentsRunning: false, customStyling: true }));
vi.mock("../pi-toolkit-lib/background-bash.js", () => ({ registerBackgroundBash: () => ({ backgroundForeground: wiring.bash, hasForeground: () => wiring.bashRunning }) }));
vi.mock("../pi-toolkit-lib/unified-subagents/index.js", () => ({ registerUnifiedSubagents: () => ({ backgroundForeground: wiring.agents, hasForeground: () => wiring.agentsRunning }) }));
vi.mock("../pi-toolkit-lib/toolkit-settings.js", () => ({
	LITE_REASONING_LEVELS: [],
	loadToolkitSettings: () => ({ customStyling: wiring.customStyling, compactTools: false }),
	saveToolkitSettings: vi.fn(),
}));
vi.mock("../pi-toolkit-lib/ask-user-question/register.js", () => ({ default: vi.fn() }));
vi.mock("../pi-toolkit-lib/analytics/register.js", () => ({ default: vi.fn() }));
vi.mock("../pi-toolkit-lib/compact-context.js", () => ({ default: vi.fn() }));
vi.mock("../pi-toolkit-lib/goals.js", () => ({ default: vi.fn() }));
vi.mock("../pi-toolkit-lib/usage.js", () => ({ default: vi.fn() }));
vi.mock("../pi-toolkit-lib/session-title.js", () => ({ default: vi.fn(), registerLiteVirtualModel: vi.fn() }));
vi.mock("../pi-toolkit-lib/tool-reliability.js", () => ({ default: vi.fn() }));
vi.mock("../pi-toolkit-lib/transcript-padding.js", () => ({ registerTranscriptPadding: vi.fn(), TOOLKIT_OUTPUT_PADDING_X: 1 }));
import piToolkit, { ToolkitEditor } from "../index.js";

const CTRL_ENTER = "\x1b[13;5u";
const theme = { borderColor: (text: string) => text, selectList: {
	selectedPrefix: (text: string) => text, selectedText: (text: string) => text,
	description: (text: string) => text, scrollInfo: (text: string) => text, noMatch: (text: string) => text,
} };
let previous: KeybindingsManager;
let keys: KeybindingsManager;
beforeEach(() => {
	previous = getKeybindings();
	keys = new KeybindingsManager(TUI_KEYBINDINGS);
	setKeybindings(keys);
	wiring.bashRunning = false;
	wiring.agentsRunning = false;
	wiring.bash.mockReset().mockReturnValue(false);
	wiring.agents.mockReset().mockReturnValue(false);
});
afterEach(() => { setKeybindings(previous); });

function editor(detach = vi.fn(), customStyling = true) {
	const e = new ToolkitEditor({ requestRender: vi.fn() } as any, theme, keys, undefined, undefined, undefined, customStyling, detach);
	e.onSubmit = vi.fn();
	return e;
}

function rootEditor(customStyling: boolean) {
	wiring.customStyling = customStyling;
	const starts: any[] = [];
	const shutdown: any[] = [];
	const pi = {
		on: (name: string, handler: any) => { if (name === "session_start") starts.push(handler); if (name === "session_shutdown") shutdown.push(handler); },
		registerTool: vi.fn(), registerCommand: vi.fn(), registerMarkdownTransformer: vi.fn(),
	};
	piToolkit(pi as any);
	let factory: any;
	const queue = { pending: false, idle: false };
	const components = new Map<string, any>();
	const ctx = { mode: "tui", hasPendingMessages: () => queue.pending, isIdle: () => queue.idle, ui: {
		getEditorComponent: () => undefined, setEditorComponent: (f: any) => { factory = f; },
		setWidget: vi.fn((key: string, content: any) => {
			components.get(key)?.dispose?.();
			components.delete(key);
			if (typeof content === "function") components.set(key, content({}, { fg: (_color: string, text: string) => text }));
		}),
	}, sessionManager: { buildSessionContext: () => ({ messages: [] }) } };
	for (const start of starts) start({}, ctx);
	return { e: factory({ requestRender: vi.fn(), terminal: { rows: 40, columns: 100 } }, theme, keys) as ToolkitEditor,
		widgets: ctx.ui.setWidget, queue, components,
		hint: (width = 100) => components.get("ptk-queued-send-hint")?.render(width).join("\n") ?? "",
		restart: () => { for (const start of starts) start({}, ctx); },
		getFactory: () => factory,
		cleanup: () => { for (const stop of shutdown) stop({}, ctx); } };
}

describe("main editor Ctrl+Enter", () => {
	it.each(["bash", "agents"])("shows only actual queued messages behind foreground %s, outside the editor", (kind) => {
		const { e, queue, hint, widgets, cleanup } = rootEditor(false);
		try {
			if (kind === "bash") wiring.bashRunning = true;
			else wiring.agentsRunning = true;
			e.setText("unsubmitted draft");
			expect(hint()).toBe("");
			// Observing submit alone is insufficient: commands/handled input need not queue.
			e.onSubmit = vi.fn();
			e.handleInput("\r");
			expect(hint()).toBe("");
			e.onSubmit = () => { queue.pending = true; };
			e.setText("steer this");
			e.handleInput("\r");
			expect(hint()).toContain("Ctrl+Enter to send now");
			expect(widgets).toHaveBeenCalledWith("ptk-queued-send-hint", expect.any(Function), { placement: "aboveEditor" });
			expect(e.render(100).join("\n")).not.toContain("Ctrl+Enter");
			e.setText("another unsent draft");
			expect(hint()).toContain("Ctrl+Enter");
			// Dequeue/clear/send changes host state without any editor input event.
			queue.pending = false;
			expect(hint()).toBe("");
			queue.pending = true;
			expect(hint()).toContain("Ctrl+Enter");
			wiring.bashRunning = wiring.agentsRunning = false;
			expect(hint()).toBe(""); // detach or task completion, even before queue drains
			wiring.bashRunning = true;
			queue.idle = true;
			expect(hint()).toBe("");
		} finally { cleanup(); }
	});

	it("tracks host follow-up queues too and disposes hints on session reset and shutdown", () => {
		const root = rootEditor(false);
		wiring.agentsRunning = true;
		// Follow-ups bypass editor onSubmit; supported host queue state still sees them.
		root.queue.pending = true;
		expect(root.hint()).toContain("Ctrl+Enter");
		const old = root.components.get("ptk-queued-send-hint");
		root.queue.pending = false;
		root.restart();
		expect(old.render(100)).toEqual([]);
		expect(root.hint()).toBe("");
		root.queue.pending = true;
		const current = root.components.get("ptk-queued-send-hint");
		expect(root.hint()).toContain("Ctrl+Enter");
		root.cleanup();
		expect(current.render(100)).toEqual([]);
		expect(root.hint()).toBe("");
	});

	it.each([true, false])("drains mixed/multiple tasks before native submit (customStyling=%s)", (styling) => {
		const order: string[] = [];
		let bash = 2;
		let agents = 3;
		wiring.bash.mockImplementation(() => { order.push("bash"); return bash-- > 0; });
		wiring.agents.mockImplementation(() => { order.push("agent"); return agents-- > 0; });
		const { e, cleanup } = rootEditor(styling);
		try {
			e.onSubmit = (text) => { order.push(`submit:${text}`); };
			e.setText("@reviewer check this");
			e.handleInput(CTRL_ENTER);
			expect(order).toEqual(["bash", "bash", "bash", "agent", "agent", "agent", "agent", "submit:@reviewer check this"]);
			expect(e.getText()).toBe("");
		} finally { cleanup(); }
	});

	it("keeps the repeat-paste hint independent and removes the main helper on shutdown", () => {
		wiring.bashRunning = true;
		const { e, widgets, cleanup, getFactory } = rootEditor(false);
		e.onSubmit = vi.fn();
		const content = "pasted content\n".repeat(15);
		e.handleInput(`\x1b[200~${content}\x1b[201~`);
		expect(widgets).toHaveBeenCalledWith("ptk-paste-hint", ["Paste the same content again to expand it inline"], { placement: "belowEditor" });
		expect(e.render(100).join("\n")).not.toContain("Ctrl+Enter to send now");
		e.handleInput(`\x1b[200~${content}\x1b[201~`);
		expect(e.getText()).toBe(content);
		expect(widgets).toHaveBeenCalledWith("ptk-paste-hint", undefined, undefined);
		cleanup();
		expect(getFactory()).toBeUndefined(); // helper belongs to the removed editor, not a stale widget
	});

	it("submits normally with no work and retains the native host history/input path", () => {
		const { e, cleanup } = rootEditor(false);
		try {
			const input = vi.fn();
			const host = { defaultEditor: e, editor: e, session: {}, flushPendingBashComponents: vi.fn(), onInputCallback: input };
			(InteractiveMode.prototype as any).setupEditorSubmitHandler.call(host);
			// Native clipboard images are inserted as temporary file paths;
			// keep those intact for the host's attachment processing and input hooks.
			const draft = "@reviewer inspect /tmp/pi-clipboard-image.png";
			e.setText(draft);
			e.handleInput(CTRL_ENTER);
			expect(input).toHaveBeenCalledWith(draft);
			expect(wiring.bash).toHaveBeenCalledOnce();
			expect(wiring.agents).toHaveBeenCalledOnce();
			e.handleInput("\x1b[A");
			expect(e.getText()).toBe(draft);
		} finally { cleanup(); }
	});

	it.each(["", " \n \t"])("does not detach or submit an empty draft %j", (draft) => {
		const detach = vi.fn();
		const e = editor(detach);
		e.setText(draft);
		const before = e.getText();
		e.handleInput(CTRL_ENTER);
		expect(detach).not.toHaveBeenCalled();
		expect(e.onSubmit).not.toHaveBeenCalled();
		expect(e.getText()).toBe(before);
	});

	it.each(["", " \n \t"])("releases queued steering without submitting again with draft %j", (draft) => {
		wiring.bashRunning = wiring.agentsRunning = true;
		let bash = 2;
		let agents = 3;
		wiring.bash.mockImplementation(() => {
			if (!bash) return false;
			wiring.bashRunning = --bash > 0;
			return true;
		});
		wiring.agents.mockImplementation(() => {
			if (!agents) return false;
			wiring.agentsRunning = --agents > 0;
			return true;
		});
		const { e, cleanup, hint, queue } = rootEditor(false);
		try {
			// Model the host queue: normal Enter submits once while work still runs.
			const queued: string[] = [];
			e.onSubmit = vi.fn((text) => { queued.push(text); queue.pending = true; });
			e.setText("steer the running tasks");
			e.handleInput("\r");
			expect(e.getText()).toBe("");
			expect(hint()).toContain("Ctrl+Enter");
			expect(wiring.bash).not.toHaveBeenCalled();
			expect(wiring.agents).not.toHaveBeenCalled();
			e.setText(draft);
			const before = e.getText(); // Native setText expands tabs.
			const nativeSubmit = vi.spyOn(e as any, "submitValue");
			e.disableSubmit = true;
			e.handleInput(CTRL_ENTER);
			expect(wiring.bash).not.toHaveBeenCalled();
			expect(wiring.agents).not.toHaveBeenCalled();
			e.disableSubmit = false;
			e.handleInput(CTRL_ENTER);
			expect(bash).toBe(0);
			expect(agents).toBe(0);
			expect(nativeSubmit).not.toHaveBeenCalled();
			expect(e.onSubmit).toHaveBeenCalledOnce();
			expect(queued).toEqual(["steer the running tasks"]);
			expect(e.getText()).toBe(before);
			expect(hint()).not.toContain("Ctrl+Enter");
			e.handleInput(CTRL_ENTER);
			expect(wiring.bash).toHaveBeenCalledTimes(3);
			expect(wiring.agents).toHaveBeenCalledTimes(4);
			expect(nativeSubmit).not.toHaveBeenCalled();
		} finally { cleanup(); }
	});

	it("honors disabled submission and fails closed if the native primitive is unavailable", () => {
		const detach = vi.fn();
		const e = editor(detach);
		e.setText("draft");
		e.disableSubmit = true;
		e.handleInput(CTRL_ENTER);
		e.disableSubmit = false;
		(e as any).submitValue = undefined;
		e.handleInput(CTRL_ENTER);
		expect(detach).not.toHaveBeenCalled();
		expect(e.onSubmit).not.toHaveBeenCalled();
		expect(e.getText()).toBe("draft");
	});

	it("keeps normal Enter, backslash-newline, and Ctrl+B on the existing path", () => {
		const detach = vi.fn();
		const e = editor(detach);
		e.setText("draft\\");
		e.handleInput("\r");
		expect(e.getText()).toBe("draft\n");
		expect(e.onSubmit).not.toHaveBeenCalled();
		e.handleInput("\r");
		expect(e.onSubmit).toHaveBeenCalledWith("draft");
		e.onExtensionShortcut = vi.fn(() => true);
		e.handleInput("\x02");
		expect(e.onExtensionShortcut).toHaveBeenCalledWith("\x02");
		expect(detach).not.toHaveBeenCalled();
	});

	it("uses native paste expansion and submission despite rebound Enter or trailing backslash", () => {
		const e = editor();
		keys.setUserBindings({ "tui.input.submit": "ctrl+s", "tui.input.newLine": "enter" });
		const content = `${"long content\n".repeat(15)}last\\`;
		e.handleInput(`\x1b[200~${content}\x1b[201~`);
		expect(e.getText()).toContain("[paste #");
		e.handleInput(CTRL_ENTER);
		expect(e.onSubmit).toHaveBeenCalledWith(content);
		expect(e.getText()).toBe("");
	});

	it.each([false, true])("does not detach/submit Ctrl+Enter bytes inside bracketed paste (split=%s)", (split) => {
		const detach = vi.fn();
		const e = editor(detach);
		if (split) {
			e.handleInput("\x1b[200~text");
			e.handleInput(CTRL_ENTER);
			e.handleInput("\x1b[201~");
		} else e.handleInput(`\x1b[200~text${CTRL_ENTER}\x1b[201~`);
		expect(detach).not.toHaveBeenCalled();
		expect(e.onSubmit).not.toHaveBeenCalled();
		expect(e.getText()).toContain("text");
	});

	it("handles a submit immediately after the paste end in the same terminal chunk", () => {
		const detach = vi.fn();
		const e = editor(detach);
		e.handleInput(`\x1b[200~draft\x1b[201~${CTRL_ENTER}`);
		expect(detach).toHaveBeenCalledOnce();
		expect(e.onSubmit).toHaveBeenCalledWith("draft");
	});

	it("submits the draft, not an autocomplete selection, and cancels autocomplete natively", () => {
		const e = editor();
		e.setText("@rev");
		// Native submitValue cancels even an open completion without applying it.
		(e as any).autocompleteState = {};
		(e as any).autocompleteList = { getSelectedItem: vi.fn(() => ({ value: "replacement" })) };
		const applyCompletion = vi.fn();
		e.setAutocompleteProvider({ getSuggestions: vi.fn(), applyCompletion } as any);
		e.handleInput(CTRL_ENTER);
		expect(applyCompletion).not.toHaveBeenCalled();
		expect(e.onSubmit).toHaveBeenCalledWith("@rev");
		expect(e.isShowingAutocomplete()).toBe(false);
	});
});
