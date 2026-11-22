// terminal-status' decisions, pure and SDK-free so node's test runner checks them
// (state.test.ts): which mark the title shows and which events ring the bell.
//
// Why a state machine of its own: upstream pi-title-status shows the red dot (and rings) on
// every agent_settled. With actor-subagents, main often settles only to wait for background
// agents, whose messages wake it again; a mark and a bell there call the user back for
// nothing. So "settled" splits into waiting (some subagent still runs) and done (none does).
// An open extension prompt and an unseen error are orthogonal to that: a prompt can open in any
// phase (a tool's confirmation while working, a /command's select while done), and an error
// stays until seen, also through a run that a subagent's message starts.
import { type BellConfig, DEFAULT_CONFIG, type Marks, type PromptKind } from "./config.ts";

export type Phase =
	| "idle" // no mark: before the first run, after Escape, or the done mark was seen
	| "working" // main runs
	| "waiting" // main settled, a subagent still runs
	| "done"; // main settled, nothing runs: the user is needed

export interface TitleState {
	phase: Phase;
	/** Consecutive polls in "waiting" that found no running subagent. */
	quietPolls: number;
	/**
	 * An extension prompt (select, confirm, input, editor, custom) waits for the user. pi coalesces
	 * nested prompts into one span, so a flag is enough. Only prompt_end clears it (and a new
	 * session): a subagent's message can wake main while a select is still open.
	 */
	promptOpen: boolean;
	/** Running subagents at the last look (settled or poll); shown as a count on the spinners. */
	running: number;
	/** The current run's last assistant message stopped with "error" or "length". */
	runFailed: boolean;
	/** A run failed and nobody has seen it yet. */
	error: boolean;
}

export type TitleEvent =
	| { type: "start" } // agent_start
	| { type: "assistant_end"; stopReason?: string } // message_end of an assistant message
	| { type: "settled"; aborted: boolean; running: number } // agent_settled
	| { type: "poll"; running: number } // periodic look at the subagents
	| { type: "seen" } // a meaningful keystroke, a focus-in or a submitted prompt
	| { type: "prompt_start"; kind: PromptKind } // ui_prompt_start
	| { type: "prompt_end" }; // ui_prompt_end

export interface Step {
	state: TitleState;
	bell: boolean;
}

export const INITIAL: TitleState = { phase: "idle", quietPolls: 0, promptOpen: false, running: 0, runFailed: false, error: false };

/**
 * Polls in a row without a running subagent before "waiting" becomes "done". The engine marks
 * a child idle at every agent_end, and pi may still retry (a fresh agent_start follows), so one
 * empty look can be a gap between attempts; a finished child that messages main wakes it within
 * that window too (agent_start ends the waiting before any bell).
 */
export const QUIET_POLLS = 2;

/**
 * Every failed run ends with an assistant message whose stopReason is "error" (provider errors,
 * and runs that threw) or "length". A retry starts a new run, whose last message decides anew.
 */
const FAILED = new Set(["error", "length"]);

export function step(s: TitleState, e: TitleEvent, bell: BellConfig = DEFAULT_CONFIG.bell): Step {
	// Every branch keeps promptOpen unless the event is about the prompt itself.
	const at = (phase: Phase): TitleState => ({ ...s, phase, quietPolls: 0 });
	switch (e.type) {
		case "start":
			return { state: { ...at("working"), runFailed: false }, bell: false };
		case "assistant_end":
			return { state: { ...s, runFailed: FAILED.has(e.stopReason ?? "") }, bell: false };
		case "settled": {
			const base = { ...s, quietPolls: 0, running: e.running, runFailed: false };
			// Escape: the user is at the keyboard; no mark (also not an old error), no bell.
			if (e.aborted) {
				const phase = e.running > 0 ? "waiting" : "idle";
				return { state: { ...base, phase, error: false }, bell: phase === "waiting" && bell.waiting };
			}
			if (s.runFailed) {
				const phase = e.running > 0 ? "waiting" : "idle";
				// One bell per unseen error: a second failure before anybody looked stays silent.
				return { state: { ...base, phase, error: true }, bell: bell.error && !s.error };
			}
			if (e.running > 0) return { state: { ...base, phase: "waiting" }, bell: bell.waiting };
			return { state: { ...base, phase: "done" }, bell: bell.done && !s.error };
		}
		case "poll": {
			if (s.phase === "working") return { state: { ...s, running: e.running }, bell: false };
			if (s.phase !== "waiting") return { state: s, bell: false };
			if (e.running > 0) return { state: { ...at("waiting"), running: e.running }, bell: false };
			const quietPolls = s.quietPolls + 1;
			// Rings even if main's run was aborted: the Escape said the user was there back then,
			// not when the last subagent finished, possibly minutes later.
			if (quietPolls >= QUIET_POLLS) return { state: { ...at("done"), running: 0 }, bell: bell.done && !s.error };
			return { state: { ...s, quietPolls, running: 0 }, bell: false };
		}
		case "seen":
			// Only the done mark and the error are notifications to acknowledge; the spinners are status.
			if (s.phase !== "done" && !s.error) return { state: s, bell: false };
			return { state: { ...(s.phase === "done" ? at("idle") : s), error: false }, bell: false };
		case "prompt_start":
			// Custom prompts never ring: the question tool, the one that matters, rings by itself
			// (BEL when its dialog opens), and the other custom UIs are mostly panels the user just
			// opened. They still show the prompt mark: the question tool waits for an answer.
			return { state: { ...s, promptOpen: true }, bell: bell.prompt && e.kind !== "custom" };
		case "prompt_end":
			return { state: { ...s, promptOpen: false }, bell: false };
	}
}

const SUPERSCRIPT_DIGITS = "⁰¹²³⁴⁵⁶⁷⁸⁹";
// One character at most, like a badge: 10 and more show as ⁿ ("many").
const superscript = (n: number) => (n > 9 ? "ⁿ" : SUPERSCRIPT_DIGITS[n]);

/**
 * The first non-empty mark in priority order: ❓ (open prompt) > ⚠️ (unseen error) > the phase's
 * mark (main's spinner, the subagent spinner, 🔔) > the idle mark. Spinners carry the count of
 * running subagents as superscript digits ("⣾³") when marks.subagents.count is on, so the count
 * stays apart from the title and from tmux's window number.
 */
export function markFor(s: TitleState, frame: number, marks: Marks = DEFAULT_CONFIG.marks): string | null {
	const spin = (frames: string[]) => {
		const f = frames[frame % frames.length] ?? "";
		return f && marks.subagents.count && s.running > 0 ? f + superscript(s.running) : f;
	};
	const phaseMark =
		s.phase === "working" ? spin(marks.working) : s.phase === "waiting" ? spin(marks.subagents.frames) : s.phase === "done" ? marks.done : "";
	return (s.promptOpen && marks.prompt) || (s.error && marks.error) || phaseMark || marks.idle || null;
}

/** Whether the shown mark changes with the frame, i.e. whether a spinner timer has anything to do. */
export function animated(s: TitleState, marks: Marks = DEFAULT_CONFIG.marks): boolean {
	const n = Math.max(marks.working.length, marks.subagents.frames.length);
	const first = markFor(s, 0, marks);
	for (let f = 1; f < n; f++) if (markFor(s, f, marks) !== first) return true;
	return false;
}

/**
 * Whether the subagents must be looked at: while waiting (the engine emits no event when a child
 * goes idle), and while main runs if the count is shown.
 */
export function polls(s: TitleState, marks: Marks = DEFAULT_CONFIG.marks): boolean {
	return s.phase === "waiting" || (s.phase === "working" && marks.subagents.count);
}

export const APP_TITLE = "π"; // the prefix of pi's own updateTerminalTitle

/** "{mark} π - {session} - {dir}": pi's own title plus the mark. tmux formats (README) rely on " π". */
export function formatTitle(mark: string | null, session: string | undefined, dir: string): string {
	let t = `${mark ? `${mark} ` : ""}${APP_TITLE} - ${session ?? ""} - ${dir}`;
	// Collapse empty segments ("π -  - dir" -> "π - dir").
	while (t.includes(" -  - ")) t = t.replaceAll(" -  - ", " - ");
	return t.replace(/^(?: - )+|(?: - )+$/g, "");
}

/** The part of actor-subagents' `globalThis.__subagentsApi_v1` this extension reads. */
export interface SubagentsListApi {
	list?: () => ReadonlyArray<{ name: string; state: string }>;
}

/**
 * Background agents in a turn right now ("running" also covers one still spawning). Paused
 * ones do not count: they wait for the user. Without the API (actor-subagents disabled or not
 * loaded) or when it fails, none run, which is upstream's behaviour.
 */
export function runningSubagents(api: SubagentsListApi | undefined): number {
	try {
		return (api?.list?.() ?? []).filter((a) => a.name !== "main" && a.state === "running").length;
	} catch {
		return 0;
	}
}

// A "meaningful" keystroke, as upstream defines it: what is left after stripping terminal
// escape sequences (arrows, kitty keys, SGR mouse reports, terminal replies) is printable,
// Enter or Backspace. Bracketed paste keeps its content, so a paste counts.
const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const CSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const SS3_RE = /\x1bO[@-~]/g;
const ESC1_RE = /\x1b[@-_]/g;

export function isMeaningfulInput(data: string): boolean {
	const s = data.replace(OSC_RE, "").replace(CSI_RE, "").replace(SS3_RE, "").replace(ESC1_RE, "");
	for (const ch of s) {
		const code = ch.codePointAt(0) ?? 0;
		if (code >= 0x20 && code !== 0x7f) return true;
		if (code === 0x0d || code === 0x0a || code === 0x7f) return true;
	}
	return false;
}
