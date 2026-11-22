// terminal-status' timing, SDK-free so runtime.test.ts drives it with fake timers: one interval
// at most, the title written only when it changes, and nothing after dispose.
//   125 ms  while the shown mark is a spinner with frames that differ (TUI only), polling the
//           subagents every 8th tick when needed;
//   1 s     otherwise while the subagents must be looked at (main waits for them, or main runs
//           and the count is shown): the engine emits no event when a child goes idle;
//   none    otherwise (idle, 🔔, ⚠️, ❓, a static mark).
import type { Config } from "./config.ts";
import { animated, INITIAL, markFor, polls, step, type TitleEvent, type TitleState } from "./state.ts";

export const SPIN_MS = 125;
export const POLL_MS = 1000;
const POLL_EVERY_TICKS = POLL_MS / SPIN_MS;

export interface Timers {
	setInterval(fn: () => void, ms: number): unknown;
	clearInterval(handle: unknown): void;
}

export interface RuntimeOptions {
	config: Config;
	/** Spin the spinners (TUI); otherwise their first frame stays. */
	animate: boolean;
	timers: Timers;
	setTitle(title: string): void;
	ringBell(): void;
	runningSubagents(): number;
	renderTitle(mark: string | null): string;
}

export type SeenSource = "keystroke" | "focus" | "submit";

export interface Runtime {
	dispatch(e: TitleEvent): void;
	/** The user has seen the terminal; keystroke and focus count if the config says so, a submit always. */
	seen(src: SeenSource): void;
	/** Write the title if it changed; force: also if not (pi wrote its own over it). */
	redraw(force?: boolean): void;
	dispose(): void;
	state(): TitleState;
}

export function createRuntime(o: RuntimeOptions): Runtime {
	const { marks, bell, seen } = o.config;
	let state = INITIAL;
	let frame = 0;
	let tick = 0;
	let timer: { handle: unknown; ms: number } | null = null;
	let lastTitle: string | undefined;
	let disposed = false;

	const poll = () => dispatch({ type: "poll", running: o.runningSubagents() });

	function stopTimer(): void {
		if (timer) o.timers.clearInterval(timer.handle);
		timer = null;
	}

	/** Keep exactly the interval the current state needs (none, spin or poll). */
	function schedule(): void {
		const ms = o.animate && animated(state, marks) ? SPIN_MS : polls(state, marks) ? POLL_MS : 0;
		if ((timer?.ms ?? 0) === ms) return;
		stopTimer();
		if (ms === SPIN_MS) {
			tick = 0;
			timer = {
				ms,
				handle: o.timers.setInterval(() => {
					frame++;
					if (++tick % POLL_EVERY_TICKS === 0 && polls(state, marks)) poll();
					else redraw();
				}, ms),
			};
		} else if (ms === POLL_MS) timer = { ms, handle: o.timers.setInterval(poll, ms) };
	}

	function redraw(force = false): void {
		if (disposed) return;
		const title = o.renderTitle(markFor(state, frame, marks));
		if (!force && title === lastTitle) return;
		lastTitle = title;
		o.setTitle(title);
	}

	function dispatch(e: TitleEvent): void {
		if (disposed) return;
		const r = step(state, e, bell);
		state = r.state;
		if (r.bell) o.ringBell();
		if (e.type === "start") frame = 0; // a new run starts its spinner at the first frame
		schedule();
		redraw();
	}

	return {
		dispatch,
		seen(src) {
			if ((src === "keystroke" && !seen.onKeystroke) || (src === "focus" && !seen.onFocus)) return;
			dispatch({ type: "seen" });
		},
		redraw,
		dispose() {
			stopTimer();
			disposed = true;
		},
		state: () => state,
	};
}

const FOCUS_IN = "\x1b[I";

/**
 * Calls onFocusIn for every terminal focus-in report (ESC [ I) on stdin, also when it is split
 * across chunks. Passive: one more "data" listener next to pi's own; it neither consumes nor
 * changes input, and adding it does not resume a paused stream. Returns the unsubscribe.
 */
export function watchFocusIn(
	stdin: { on(ev: "data", fn: (chunk: Buffer | string) => void): unknown; off(ev: "data", fn: (chunk: Buffer | string) => void): unknown },
	onFocusIn: () => void,
): () => void {
	let tail = "";
	const onData = (chunk: Buffer | string) => {
		const s = tail + (typeof chunk === "string" ? chunk : chunk.toString("latin1"));
		for (let i = s.indexOf(FOCUS_IN); i !== -1; i = s.indexOf(FOCUS_IN, i + FOCUS_IN.length)) onFocusIn();
		// Keep a possible prefix of the sequence for the next chunk, never a full match.
		const keep = s.endsWith("\x1b[") ? 2 : s.endsWith("\x1b") ? 1 : 0;
		tail = s.slice(s.length - keep);
	};
	stdin.on("data", onData);
	return () => stdin.off("data", onData);
}
