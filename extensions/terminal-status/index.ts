// pi's state in the terminal: title marks and bells, aware of actor-subagents' background agents.
//   ⠋ (spinner)  main runs
//   ⏳           main settled, but a subagent still runs (no bell: its result wakes main)
//   🔴 + bell    main settled and no subagent runs: the user is needed
//   ❓ + bell    an extension prompt (select/confirm/input/editor; custom without bell) is open
//   (no mark)    the red dot was acknowledged by a keystroke or a submitted prompt
// Title: "{mark} π - {session} - {cwd}", pi's own format plus the mark. tmux (see README.md) can turn the
// BEL into a status message, a highlighted window and a sound, and pass the title on to the outer terminal.
//
// A rewrite of npm:pi-title-status 0.2.1 (MIT, waqiju), which knows only agent_settled and so
// shows the dot and rings whenever main waits for its subagents, merged with the prompt bell of
// pi-tmux-bell. One extension owns every bell: only it knows whether a subagent still runs, and a
// single owner cannot ring twice for one event. Not on turn_end or agent_end: turn_end fires
// after every tool round of a running task, and after agent_end pi may still retry, compact or
// continue with queued messages (agent_settled is the final idle signal).
//
// The decisions live in state.ts and config.ts (tested); this file wires pi's events, the
// settings file and the timers to them. Settings: <agentDir>/terminal-status.json, overrides of
// config.ts' defaults, read at every session start (so /reload picks up an edit).
import { readFileSync } from "node:fs";
import path from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { type Config, DEFAULT_CONFIG, parseConfig } from "./config.ts";
import { INITIAL, isMeaningfulInput, markFor, runningSubagents, step, type SubagentsListApi, type TitleEvent } from "./state.ts";

const APP_TITLE = "π"; // the prefix of pi's own updateTerminalTitle
const SPIN_INTERVAL_MS = 100;
// While waiting: how often the subagents are looked at. The engine emits no event when a child
// goes idle (only when it starts, is paused, killed or fails), so polling is the only reliable
// signal; one list() a second costs nothing.
const POLL_INTERVAL_MS = 1000;

// Looked up on every use, not at load: actor-subagents may load after this extension, or not at all.
const subagentsApi = () => (globalThis as Record<string, unknown>).__subagentsApi_v1 as SubagentsListApi | undefined;

// Settings warnings already shown. Module scope, not the factory's: pi calls the factory again for
// every session (/new, /resume, /fork), so a closure would repeat each warning on every switch.
// The module itself stays loaded until /reload, which re-imports it and may show a warning again.
const notified = new Set<string>();

/** The settings file: none means the defaults, silently; unreadable or invalid JSON, the defaults and a warning. */
function loadConfig(): { config: Config; warnings: string[] } {
	const file = path.join(getAgentDir(), "terminal-status.json");
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return { config: DEFAULT_CONFIG, warnings: [] };
		return { config: DEFAULT_CONFIG, warnings: [`terminal-status: cannot read ${file} (${(e as Error).message}); using the defaults`] };
	}
	try {
		return parseConfig(JSON.parse(text));
	} catch (e) {
		return { config: DEFAULT_CONFIG, warnings: [`terminal-status: ${file} is not valid JSON (${(e as Error).message}); using the defaults`] };
	}
}

export default function (pi: ExtensionAPI) {
	let state = INITIAL;
	let timer: ReturnType<typeof setInterval> | null = null;
	let frame = 0;
	// pi writes its own title after session_start (and after a session switch); until this
	// extension has written one, the first meaningful keystroke takes the title over.
	let titleClaimed = false;
	let sessionName: string | undefined;
	let unsubscribeInput: (() => void) | null = null;
	let config = DEFAULT_CONFIG;

	function renderTitle(mark: string | null): string {
		let t = `${mark ? `${mark} ` : ""}${APP_TITLE} - ${sessionName ?? ""} - ${path.basename(process.cwd())}`;
		// Collapse empty segments ("π -  - dir" -> "π - dir").
		while (t.includes(" -  - ")) t = t.replaceAll(" -  - ", " - ");
		return t.replace(/^(?: - )+|(?: - )+$/g, "");
	}

	function draw(ctx: ExtensionContext): void {
		titleClaimed = true;
		ctx.ui.setTitle(renderTitle(markFor(state, frame, config.marks)));
	}

	function refreshSessionName(): void {
		try {
			sessionName = pi.getSessionName();
		} catch {
			// After a session replacement the old instance's runtime is gone; keep the cached name.
		}
	}

	function stopTimer(): void {
		if (timer) clearInterval(timer);
		timer = null;
	}

	function ringBell(ctx: ExtensionContext): void {
		// TUI only (as upstream): in print/json/rpc mode nobody sits at this terminal. On stderr:
		// stdout belongs to the TUI renderer.
		if (ctx.mode === "tui") process.stderr.write("\x07");
	}

	/** Apply one event; (re)arm the timer the new phase needs: spinner frames or subagent polls. */
	function apply(ctx: ExtensionContext, e: TitleEvent): void {
		const before = state;
		const r = step(state, e, config.bell);
		state = r.state;
		if (r.bell) ringBell(ctx);
		// Redraw on a phase change, a new run (the spinner restarts) or a prompt opening/closing.
		if (state.phase === before.phase && state.promptOpen === before.promptOpen && e.type !== "start") return;
		stopTimer();
		frame = 0;
		// The spinner only means something in the TUI: in rpc mode a setTitle every 100 ms is noise.
		if (state.phase === "working" && ctx.mode !== "tui") {
			if (state.promptOpen !== before.promptOpen) draw(ctx);
			return;
		}
		draw(ctx);
		if (state.phase === "working") {
			timer = setInterval(() => {
				frame++;
				draw(ctx);
			}, SPIN_INTERVAL_MS);
		} else if (state.phase === "waiting") {
			timer = setInterval(() => apply(ctx, { type: "poll", running: runningSubagents(subagentsApi()) }), POLL_INTERVAL_MS);
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		refreshSessionName();
		stopTimer();
		state = INITIAL;
		titleClaimed = false; // pi's own title takes the place again after a rebind
		const loaded = loadConfig();
		config = loaded.config;
		for (const w of loaded.warnings) {
			if (ctx.mode === "tui" && !notified.has(w)) ctx.ui.notify(w, "warning");
			notified.add(w);
		}
		// No setTitle here: pi sets its own, in the same format.
		unsubscribeInput?.();
		unsubscribeInput = null;
		if (ctx.mode === "tui") {
			unsubscribeInput = ctx.ui.onTerminalInput((data) => {
				if (!isMeaningfulInput(data)) return undefined;
				if (state.phase === "done") apply(ctx, { type: "input" });
				else if (!titleClaimed) draw(ctx);
				return undefined; // observe only: neither consume nor change the input
			});
		}
	});

	pi.on("agent_start", async (_event, ctx) => {
		refreshSessionName();
		apply(ctx, { type: "start" });
	});

	// Final idle (no retry, no queued follow-up). Subagents are counted now: one that is still
	// running delays the dot and the bell until polls find none.
	pi.on("agent_settled", async (event, ctx) => {
		apply(ctx, { type: "settled", aborted: event.aborted, running: runningSubagents(subagentsApi()) });
	});

	// Extension prompts only (ctx.ui.select/confirm/input/editor/custom), not pi's own editor.
	pi.on("ui_prompt_start", async (event, ctx) => {
		apply(ctx, { type: "prompt_start", kind: event.kind });
	});
	pi.on("ui_prompt_end", async (_event, ctx) => {
		apply(ctx, { type: "prompt_end" });
	});

	// pi's own updateTerminalTitle runs before extension handlers, so this redraw puts the mark back.
	pi.on("session_info_changed", async (event, ctx) => {
		sessionName = event.name;
		if (state.phase === "working" && timer) return; // the next spinner frame carries the name
		draw(ctx);
	});

	// Fallback for submissions the keystroke filter cannot see (e.g. Ctrl+Enter, a pure escape sequence).
	pi.on("input", async (event, ctx) => {
		if (event.source === "interactive" && state.phase === "done") apply(ctx, { type: "input" });
		return { action: "continue" as const };
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		stopTimer();
		unsubscribeInput?.();
		unsubscribeInput = null;
		try {
			ctx.ui.setTitle(renderTitle(null));
		} catch {
			// After a session replacement the old UI may be gone.
		}
	});
}
