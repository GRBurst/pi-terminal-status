// pi's state in the terminal: title marks and bells, aware of actor-subagents' background agents.
// Priority (the first that applies decides the mark; all configurable, see config.ts):
//   ❓ + bell    an extension prompt (select/confirm/input/editor; custom without bell) is open
//   ⚠️ + bell    main's run failed (last assistant message stopped with error or length), until seen
//   ⠋ (spinner)  main runs; "³" appended while 3 subagents run (⠋³)
//   ⣾³           main settled, but subagents still run (no bell: their result wakes main)
//   🔔 + bell    main settled and nothing runs: the user is needed
//   (no mark)    idle, after Escape, or 🔔/⚠️ was seen (keystroke, focus-in, submitted prompt)
// Title: "{mark} π - {session} - {cwd}", pi's own format plus the mark. tmux (see README.md) can turn the
// BEL into a status message, a highlighted window and a sound, show each window's mark in its status
// line, and pass the title on to the outer terminal.
//
// A rewrite of npm:pi-title-status 0.2.1 (MIT, waqiju), which knows only agent_settled and so
// shows the dot and rings whenever main waits for its subagents, merged with the prompt bell of
// pi-tmux-bell. One extension owns every bell: only it knows whether a subagent still runs, and a
// single owner cannot ring twice for one event. Not on turn_end or agent_end: turn_end fires
// after every tool round of a running task, and after agent_end pi may still retry, compact or
// continue with queued messages (agent_settled is the final idle signal).
//
// The decisions live in state.ts, the timers in runtime.ts, the settings in config.ts (all tested);
// this file wires pi's events and the settings file to them. Settings: <agentDir>/terminal-status.json,
// overrides of config.ts' defaults, read at every session start (so /reload picks up an edit).
import { readFileSync } from "node:fs";
import path from "node:path";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { type Config, DEFAULT_CONFIG, parseConfig } from "./config.ts";
import { createRuntime, type Runtime, watchFocusIn } from "./runtime.ts";
import { formatTitle, isMeaningfulInput, runningSubagents, type SubagentsListApi } from "./state.ts";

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
	let rt: Runtime | null = null;
	let sessionName: string | undefined;
	// Everything a session start sets up and its shutdown (or the next start) tears down.
	let cleanups: (() => void)[] = [];

	const renderTitle = (mark: string | null) => formatTitle(mark, sessionName, path.basename(process.cwd()));

	function refreshSessionName(): void {
		try {
			sessionName = pi.getSessionName();
		} catch {
			// After a session replacement the old instance's runtime is gone; keep the cached name.
		}
	}

	function teardown(): void {
		for (const c of cleanups) c();
		cleanups = [];
		rt = null;
	}

	pi.on("session_start", async (_event, ctx) => {
		teardown(); // /new, /resume, /reload: never two runtimes, timers or listeners
		refreshSessionName();
		// Print and json mode (e.g. actor-subagents' children): no terminal, nobody to call.
		if (!ctx.hasUI) return;
		const tui = ctx.mode === "tui";
		const { config, warnings } = loadConfig();
		for (const w of warnings) {
			if (tui && !notified.has(w)) ctx.ui.notify(w, "warning");
			notified.add(w);
		}
		const runtime = createRuntime({
			config,
			// The spinner only means something in the TUI: in rpc mode a setTitle every 125 ms is noise.
			animate: tui,
			timers: { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>) },
			setTitle: (t) => {
				try {
					ctx.ui.setTitle(t);
				} catch {
					// After a session replacement the old UI may be gone.
				}
			},
			// TUI only (as upstream): in rpc mode nobody sits at this terminal. On stderr: stdout
			// belongs to the TUI renderer.
			ringBell: () => {
				if (tui) process.stderr.write("\x07");
			},
			runningSubagents: () => runningSubagents(subagentsApi()),
			renderTitle,
		});
		rt = runtime;
		cleanups.push(() => runtime.dispose());
		// No setTitle here: pi sets its own, in the same format.
		if (tui) {
			cleanups.push(
				ctx.ui.onTerminalInput((data) => {
					if (isMeaningfulInput(data)) runtime.seen("keystroke");
					return undefined; // observe only: neither consume nor change the input
				}),
			);
			// Focus-in (ESC [ I): pi's fullscreen TUI enables focus reporting (ESC [ ? 1004 h) but its
			// viewport consumes the reports before onTerminalInput, so a passive look at stdin is the
			// only way to see them. It never consumes or changes input; inert where pi does not enable
			// focus reporting (and without tmux focus-events).
			if (config.seen.onFocus) cleanups.push(watchFocusIn(process.stdin, () => runtime.seen("focus")));
		}
	});

	pi.on("agent_start", async () => {
		refreshSessionName();
		rt?.dispatch({ type: "start" });
	});

	// The last assistant message of a run says whether it failed (stopReason error or length).
	pi.on("message_end", async (event) => {
		if (event.message.role === "assistant") rt?.dispatch({ type: "assistant_end", stopReason: event.message.stopReason });
	});

	// Final idle (no retry, no queued follow-up). Subagents are counted now: one that is still
	// running delays 🔔 and the bell until polls find none.
	pi.on("agent_settled", async (event) => {
		rt?.dispatch({ type: "settled", aborted: event.aborted, running: runningSubagents(subagentsApi()) });
	});

	// Extension prompts only (ctx.ui.select/confirm/input/editor/custom), not pi's own editor.
	pi.on("ui_prompt_start", async (event) => {
		rt?.dispatch({ type: "prompt_start", kind: event.kind });
	});
	pi.on("ui_prompt_end", async () => {
		rt?.dispatch({ type: "prompt_end" });
	});

	// pi's own updateTerminalTitle runs before extension handlers, so this rewrite puts the mark back.
	pi.on("session_info_changed", async (event) => {
		sessionName = event.name;
		rt?.redraw(true);
	});

	// A submitted prompt always counts as seen (also Ctrl+Enter, which the keystroke filter cannot see).
	pi.on("input", async (event) => {
		if (event.source === "interactive") rt?.seen("submit");
		return { action: "continue" as const };
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		const hadUI = rt !== null;
		teardown();
		if (!hadUI) return;
		try {
			ctx.ui.setTitle(renderTitle(null));
		} catch {
			// After a session replacement the old UI may be gone.
		}
	});
}
