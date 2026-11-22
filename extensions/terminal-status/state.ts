// terminal-status' decisions, pure and SDK-free so node's test runner checks them
// (state.test.ts): which mark the title shows and which events ring the bell.
//
// Why a state machine of its own: upstream pi-title-status shows the red dot (and rings) on
// every agent_settled. With actor-subagents, main often settles only to wait for background
// agents, whose messages wake it again; a red dot and a bell there call the user back for
// nothing. So "settled" splits into waiting (some subagent still runs) and done (none does).
// An open extension prompt is orthogonal to that: it can open in any phase (a tool's
// confirmation while working, a /command's select while done).
import { type BellConfig, DEFAULT_CONFIG, type Marks, type PromptKind } from "./config.ts";

export type Phase =
	| "idle" // no mark: before the first run, or the red dot was acknowledged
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
}

export type TitleEvent =
	| { type: "start" } // agent_start
	| { type: "settled"; aborted: boolean; running: number } // agent_settled
	| { type: "poll"; running: number } // periodic look at the subagents while waiting
	| { type: "input" } // a meaningful keystroke or a submitted prompt
	| { type: "prompt_start"; kind: PromptKind } // ui_prompt_start
	| { type: "prompt_end" }; // ui_prompt_end

export interface Step {
	state: TitleState;
	bell: boolean;
}

export const INITIAL: TitleState = { phase: "idle", quietPolls: 0, promptOpen: false };

/**
 * Polls in a row without a running subagent before "waiting" becomes "done". The engine marks
 * a child idle at every agent_end, and pi may still retry (a fresh agent_start follows), so one
 * empty look can be a gap between attempts; a finished child that messages main wakes it within
 * that window too (agent_start ends the waiting before any bell).
 */
export const QUIET_POLLS = 2;

export function step(s: TitleState, e: TitleEvent, bell: BellConfig = DEFAULT_CONFIG.bell): Step {
	// Every branch keeps promptOpen unless the event is about the prompt itself.
	const at = (phase: Phase): TitleState => ({ ...s, phase, quietPolls: 0 });
	switch (e.type) {
		case "start":
			return { state: at("working"), bell: false };
		case "settled":
			if (e.running > 0) return { state: at("waiting"), bell: bell.waiting };
			// After Escape the user is at the keyboard already.
			return { state: at("done"), bell: bell.done && !e.aborted };
		case "poll": {
			if (s.phase !== "waiting") return { state: s, bell: false };
			if (e.running > 0) return { state: at("waiting"), bell: false };
			const quietPolls = s.quietPolls + 1;
			// Rings even if main's run was aborted: the Escape said the user was there back then,
			// not when the last subagent finished, possibly minutes later.
			if (quietPolls >= QUIET_POLLS) return { state: at("done"), bell: bell.done };
			return { state: { ...s, quietPolls }, bell: false };
		}
		case "input":
			// Only the red dot is a notification to acknowledge; spinner and hourglass are status.
			return { state: s.phase === "done" ? at("idle") : s, bell: false };
		case "prompt_start":
			// Custom prompts never ring: the question tool, the one that matters, rings by itself
			// (BEL when its dialog opens), and the other custom UIs are mostly panels the user just
			// opened. They still show the prompt mark: the question tool waits for an answer.
			return { state: { ...s, promptOpen: true }, bell: bell.prompt && e.kind !== "custom" };
		case "prompt_end":
			return { state: { ...s, promptOpen: false }, bell: false };
	}
}

/** The open prompt's mark wins (it is what needs the user now); an empty one shows the phase mark. */
export function markFor(s: TitleState, frame: number, marks: Marks = DEFAULT_CONFIG.marks): string | null {
	const m =
		s.promptOpen && marks.prompt
			? marks.prompt
			: s.phase === "idle"
				? ""
				: s.phase === "working"
					? (marks.working[frame % marks.working.length] ?? "")
					: marks[s.phase];
	return m || null;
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
