// Run: node --test extensions/terminal-status/*.test.ts (Node >= 23.6 strips the types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG } from "./config.ts";
import {
	animated,
	formatTitle,
	INITIAL,
	isMeaningfulInput,
	markFor,
	polls,
	QUIET_POLLS,
	runningSubagents,
	step,
	type TitleState,
} from "./state.ts";

const S = (over: Partial<TitleState>): TitleState => ({ ...INITIAL, ...over });
const working = S({ phase: "working" });
const waiting = S({ phase: "waiting", running: 2 });
const done = S({ phase: "done" });
const failed = S({ error: true });

test("a run starting shows the spinner, from any state, without a bell", () => {
	for (const s of [INITIAL, waiting, done]) assert.deepEqual(step(s, { type: "start" }), { state: { ...working, running: s.running }, bell: false });
});

test("a run starting forgets the failure of the attempt before", () => {
	assert.deepEqual(step(S({ phase: "working", runFailed: true }), { type: "start" }).state, working);
});

test("settling with no subagent running: done mark and one bell", () => {
	assert.deepEqual(step(working, { type: "settled", aborted: false, running: 0 }), { state: done, bell: true });
});

test("settling after Escape: no mark, no bell", () => {
	const r = step(working, { type: "settled", aborted: true, running: 0 });
	assert.deepEqual(r, { state: INITIAL, bell: false });
	assert.equal(markFor(r.state, 0), null);
});

test("settling after Escape clears an unseen error", () => {
	assert.deepEqual(step(S({ phase: "working", error: true }), { type: "settled", aborted: true, running: 0 }), { state: INITIAL, bell: false });
});

test("settling while subagents run: waiting, no bell, aborted or not", () => {
	for (const aborted of [false, true])
		assert.deepEqual(step(working, { type: "settled", aborted, running: 2 }), { state: waiting, bell: false });
});

test("settling while subagents run shows the subagent spinner with the count", () => {
	const s = step(working, { type: "settled", aborted: false, running: 3 }).state;
	assert.equal(markFor(s, 0), "⣾³");
	assert.equal(markFor(s, 1), "⣽³");
});

test("waiting stays waiting while a subagent runs, and records the count", () => {
	assert.deepEqual(step(waiting, { type: "poll", running: 1 }), { state: { ...waiting, running: 1 }, bell: false });
});

test("waiting turns into the done mark and one bell only after QUIET_POLLS polls without a running subagent", () => {
	let s = waiting;
	for (let i = 1; i < QUIET_POLLS; i++) {
		const r = step(s, { type: "poll", running: 0 });
		assert.deepEqual(r, { state: { ...waiting, running: 0, quietPolls: i }, bell: false });
		s = r.state;
	}
	assert.deepEqual(step(s, { type: "poll", running: 0 }), { state: done, bell: true });
});

test("a subagent running again resets the quiet count (a retry gap is not the end)", () => {
	const quiet = step(waiting, { type: "poll", running: 0 }).state;
	assert.deepEqual(step(quiet, { type: "poll", running: 1 }), { state: { ...waiting, running: 1 }, bell: false });
});

test("polls while working record the count; in idle and done they change nothing", () => {
	assert.deepEqual(step(working, { type: "poll", running: 2 }), { state: { ...working, running: 2 }, bell: false });
	for (const s of [INITIAL, done]) assert.deepEqual(step(s, { type: "poll", running: 1 }), { state: s, bell: false });
});

test("seen clears the error and the done mark, but neither spinner", () => {
	assert.deepEqual(step(done, { type: "seen" }), { state: INITIAL, bell: false });
	assert.deepEqual(step(failed, { type: "seen" }), { state: INITIAL, bell: false });
	assert.deepEqual(step(S({ phase: "done", error: true }), { type: "seen" }), { state: INITIAL, bell: false });
	for (const s of [INITIAL, working, waiting]) assert.deepEqual(step(s, { type: "seen" }), { state: s, bell: false });
});

// -- errors

test("a run whose last assistant message stopped with error or length shows ⚠️ with one bell", () => {
	for (const stopReason of ["error", "length"]) {
		const ended = step(working, { type: "assistant_end", stopReason }).state;
		const r = step(ended, { type: "settled", aborted: false, running: 0 });
		assert.deepEqual(r, { state: failed, bell: true }, stopReason);
		assert.equal(markFor(r.state, 0), "⚠️");
	}
});

test("other stop reasons are no failure", () => {
	for (const stopReason of ["stop", "toolUse", "aborted", undefined]) {
		const ended = step(S({ phase: "working", runFailed: true }), { type: "assistant_end", stopReason }).state;
		assert.deepEqual(step(ended, { type: "settled", aborted: false, running: 0 }), { state: done, bell: true }, String(stopReason));
	}
});

test("a retry that succeeds clears the failure", () => {
	let s = step(working, { type: "assistant_end", stopReason: "error" }).state;
	s = step(s, { type: "start" }).state;
	s = step(s, { type: "assistant_end", stopReason: "stop" }).state;
	assert.deepEqual(step(s, { type: "settled", aborted: false, running: 0 }), { state: done, bell: true });
});

test("bell.error = false: the error shows silently", () => {
	const ended = step(working, { type: "assistant_end", stopReason: "error" }).state;
	assert.deepEqual(step(ended, { type: "settled", aborted: false, running: 0 }, { ...DEFAULT_CONFIG.bell, error: false }), {
		state: failed,
		bell: false,
	});
});

test("a failed run while subagents run: ⚠️ over the subagent spinner", () => {
	const ended = step(working, { type: "assistant_end", stopReason: "error" }).state;
	const r = step(ended, { type: "settled", aborted: false, running: 2 });
	assert.deepEqual(r, { state: { ...waiting, error: true }, bell: true });
	assert.equal(markFor(r.state, 0), "⚠️");
});

test("an unseen error survives a run started by a subagent", () => {
	const s = step(failed, { type: "start" }).state;
	assert.equal(s.error, true);
	assert.equal(markFor(s, 0), "⚠️");
	assert.equal(step(s, { type: "settled", aborted: false, running: 0 }).state.error, true);
});

test("no done bell while an unseen error is pending", () => {
	const running = step(failed, { type: "start" }).state;
	assert.deepEqual(step(running, { type: "settled", aborted: false, running: 0 }), { state: { ...done, error: true }, bell: false });
	const w = { ...waiting, error: true, quietPolls: QUIET_POLLS - 1 };
	assert.deepEqual(step(w, { type: "poll", running: 0 }), { state: { ...done, error: true, running: 0 }, bell: false });
	// A second failure does not ring again either.
	const again = step(running, { type: "assistant_end", stopReason: "error" }).state;
	assert.deepEqual(step(again, { type: "settled", aborted: false, running: 0 }), { state: failed, bell: false });
});

// -- marks

test("marks: none when idle, a spinner frame while working, the subagent spinner while waiting, 🔔 when done", () => {
	assert.equal(markFor(INITIAL, 0), null);
	assert.equal(markFor(working, 0), "⠋");
	assert.equal(markFor(working, 11), "⠙");
	assert.equal(markFor(S({ phase: "waiting" }), 0), "⣾");
	assert.equal(markFor(done, 0), "🔔");
	assert.equal(markFor(INITIAL, 0, { ...DEFAULT_CONFIG.marks, idle: "·" }), "·");
});

test("markFor appends the count to both spinners, not at 0 or with count:false", () => {
	assert.equal(markFor({ ...working, running: 3 }, 0), "⠋³");
	assert.equal(markFor({ ...waiting, running: 3 }, 0), "⣾³");
	assert.equal(markFor({ ...working, running: 0 }, 0), "⠋");
	const noCount = { ...DEFAULT_CONFIG.marks, subagents: { ...DEFAULT_CONFIG.marks.subagents, count: false } };
	assert.equal(markFor({ ...working, running: 3 }, 0, noCount), "⠋");
	assert.equal(markFor({ ...waiting, running: 3 }, 0, noCount), "⣾");
	assert.equal(markFor({ ...done, running: 3 }, 0), "🔔");
	assert.equal(markFor({ ...waiting, running: 9 }, 0), "⣾⁹");
	assert.equal(markFor({ ...waiting, running: 12 }, 0), "⣾ⁿ"); // one character at most
});

test("prompt beats error beats spinners", () => {
	const all = S({ phase: "working", running: 2, error: true, promptOpen: true });
	assert.equal(markFor(all, 0), "❓");
	assert.equal(markFor({ ...all, promptOpen: false }, 0), "⚠️");
	assert.equal(markFor({ ...all, promptOpen: false, error: false }, 0), "⠋²");
	assert.equal(markFor(S({ phase: "done", promptOpen: true }), 0), "❓");
	assert.equal(markFor(S({ promptOpen: true }), 0), "❓");
});

test("empty marks fall through to the next one", () => {
	const marks = { ...DEFAULT_CONFIG.marks, prompt: "", error: "", working: [], done: "" };
	assert.equal(markFor(S({ phase: "waiting", promptOpen: true, error: true }), 0, marks), "⣾");
	assert.equal(markFor({ ...working, running: 2 }, 5, marks), null);
	assert.equal(markFor(done, 0, marks), null);
	assert.equal(markFor(done, 0, { ...marks, idle: "·" }), "·");
});

test("animated is true exactly when the mark changes with the frame", () => {
	assert.equal(animated(working), true);
	assert.equal(animated(waiting), true);
	for (const s of [INITIAL, done, failed, { ...working, error: true }, { ...waiting, promptOpen: true }]) assert.equal(animated(s), false);
	assert.equal(animated(working, { ...DEFAULT_CONFIG.marks, working: ["⠋"] }), false);
	assert.equal(animated(working, { ...DEFAULT_CONFIG.marks, working: ["x", "x"] }), false);
	assert.equal(animated(working, { ...DEFAULT_CONFIG.marks, working: [] }), false);
});

test("polls: while waiting, and while working if the count is shown", () => {
	assert.equal(polls(waiting), true);
	assert.equal(polls(working), true);
	assert.equal(polls(working, { ...DEFAULT_CONFIG.marks, subagents: { ...DEFAULT_CONFIG.marks.subagents, count: false } }), false);
	for (const s of [INITIAL, done, failed]) assert.equal(polls(s), false);
});

test('formatTitle: "{mark} π - {session} - {dir}"', () => {
	assert.equal(formatTitle("⠋", "s", "dir"), "⠋ π - s - dir");
	assert.equal(formatTitle(null, "s", "dir"), "π - s - dir");
	assert.equal(formatTitle("🔔", undefined, "dir"), "🔔 π - dir");
	assert.equal(formatTitle(null, "", ""), "π");
});

test("runningSubagents counts running agents other than main; no API counts as none", () => {
	const list = [
		{ name: "main", state: "running" as const },
		{ name: "a", state: "running" as const },
		{ name: "b", state: "idle" as const },
		{ name: "c", state: "paused" as const },
		{ name: "d", state: "running" as const },
	];
	assert.equal(runningSubagents({ list: () => list }), 2);
	assert.equal(runningSubagents(undefined), 0);
	assert.equal(runningSubagents({}), 0);
	assert.equal(
		runningSubagents({
			list: () => {
				throw new Error("engine gone");
			},
		}),
		0,
	);
});

test("meaningful input: printable text, Enter and Backspace; not bare escape sequences", () => {
	for (const s of ["a", " ", "中", "\r", "\n", "\x7f", "\x1b[200~paste\x1b[201~"]) assert.equal(isMeaningfulInput(s), true, JSON.stringify(s));
	for (const s of ["\x1b[A", "\x1bOB", "\x1b[<0;10;5M", "\x1b]11;rgb:0000/0000/0000\x07", "\x1bP", "\x03", "\x1b[I", "\x1b[O"])
		assert.equal(isMeaningfulInput(s), false, JSON.stringify(s));
});

// -- prompts and configuration

const open = (s: TitleState): TitleState => ({ ...s, promptOpen: true });
const bellWith = (over: Partial<typeof DEFAULT_CONFIG.bell>) => ({ ...DEFAULT_CONFIG.bell, ...over });

test("a prompt opening marks the prompt open and rings, in any phase", () => {
	for (const s of [INITIAL, working, waiting, done, failed])
		for (const kind of ["select", "confirm", "input", "editor"] as const)
			assert.deepEqual(step(s, { type: "prompt_start", kind }), { state: open(s), bell: true }, `${s.phase} ${kind}`);
});

test("a custom prompt shows as open but never rings (the question tool rings by itself)", () => {
	assert.deepEqual(step(working, { type: "prompt_start", kind: "custom" }), { state: open(working), bell: false });
});

test("bell.prompt = false keeps prompts silent", () => {
	assert.deepEqual(step(working, { type: "prompt_start", kind: "confirm" }, bellWith({ prompt: false })), { state: open(working), bell: false });
});

test("a prompt closing clears promptOpen, silently", () => {
	assert.deepEqual(step(open(done), { type: "prompt_end" }), { state: done, bell: false });
});

test("start and settled keep an open prompt (only prompt_end closes it)", () => {
	assert.deepEqual(step(open(waiting), { type: "start" }), { state: open({ ...working, running: 2 }), bell: false });
	assert.deepEqual(step(open(working), { type: "settled", aborted: false, running: 1 }), { state: open({ ...waiting, running: 1 }), bell: false });
	assert.deepEqual(step(open(working), { type: "settled", aborted: false, running: 0 }), { state: open(done), bell: true });
});

test("seen acknowledges the done mark but keeps an open prompt", () => {
	assert.deepEqual(step(open(done), { type: "seen" }), { state: open(INITIAL), bell: false });
});

test("polls keep an open prompt: running, quiet and quiet-to-done", () => {
	assert.deepEqual(step(open(waiting), { type: "poll", running: 1 }), { state: open({ ...waiting, running: 1 }), bell: false });
	const quiet = step(open(waiting), { type: "poll", running: 0 });
	assert.deepEqual(quiet, { state: { ...open(waiting), running: 0, quietPolls: 1 }, bell: false });
	assert.deepEqual(step({ ...open(waiting), quietPolls: QUIET_POLLS - 1 }, { type: "poll", running: 0 }), { state: open(done), bell: true });
});

test("bell.done = false: settling and the last subagent stopping stay silent", () => {
	const b = bellWith({ done: false });
	assert.deepEqual(step(working, { type: "settled", aborted: false, running: 0 }, b), { state: done, bell: false });
	assert.deepEqual(step({ ...waiting, quietPolls: QUIET_POLLS - 1 }, { type: "poll", running: 0 }, b), { state: done, bell: false });
});

test("bell.waiting = true rings when main settles while subagents run, aborted or not", () => {
	for (const aborted of [false, true])
		assert.deepEqual(step(working, { type: "settled", aborted, running: 2 }, bellWith({ waiting: true })), { state: waiting, bell: true });
});
