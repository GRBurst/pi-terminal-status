// Run: node --test extensions/terminal-status/*.test.ts (Node >= 23.6 strips the types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG } from "./config.ts";
import { INITIAL, isMeaningfulInput, markFor, QUIET_POLLS, runningSubagents, step, type TitleState } from "./state.ts";

const working: TitleState = { phase: "working", quietPolls: 0, promptOpen: false };
const waiting: TitleState = { phase: "waiting", quietPolls: 0, promptOpen: false };
const done: TitleState = { phase: "done", quietPolls: 0, promptOpen: false };

test("a run starting shows the spinner, from any state, without a bell", () => {
	for (const s of [INITIAL, waiting, done]) assert.deepEqual(step(s, { type: "start" }), { state: working, bell: false });
});

test("settling with no subagent running: red dot and one bell", () => {
	assert.deepEqual(step(working, { type: "settled", aborted: false, running: 0 }), { state: done, bell: true });
});

test("settling after Escape: red dot, no bell (the user is at the keyboard)", () => {
	assert.deepEqual(step(working, { type: "settled", aborted: true, running: 0 }), { state: done, bell: false });
});

test("settling while subagents run: waiting mark, no bell, aborted or not", () => {
	for (const aborted of [false, true])
		assert.deepEqual(step(working, { type: "settled", aborted, running: 2 }), { state: waiting, bell: false });
});

test("waiting stays waiting while a subagent runs", () => {
	assert.deepEqual(step(waiting, { type: "poll", running: 1 }), { state: waiting, bell: false });
});

test("waiting turns into the red dot and one bell only after QUIET_POLLS polls without a running subagent", () => {
	let s = waiting;
	for (let i = 1; i < QUIET_POLLS; i++) {
		const r = step(s, { type: "poll", running: 0 });
		assert.deepEqual(r, { state: { ...waiting, quietPolls: i }, bell: false });
		s = r.state;
	}
	assert.deepEqual(step(s, { type: "poll", running: 0 }), { state: done, bell: true });
});

test("a subagent running again resets the quiet count (a retry gap is not the end)", () => {
	const quiet = step(waiting, { type: "poll", running: 0 }).state;
	assert.deepEqual(step(quiet, { type: "poll", running: 1 }), { state: waiting, bell: false });
});

test("polls outside the waiting state change nothing", () => {
	for (const s of [INITIAL, working, done]) assert.deepEqual(step(s, { type: "poll", running: 0 }), { state: s, bell: false });
});

test("input clears the red dot but neither the spinner nor the waiting mark", () => {
	assert.deepEqual(step(done, { type: "input" }), { state: INITIAL, bell: false });
	for (const s of [INITIAL, working, waiting]) assert.deepEqual(step(s, { type: "input" }), { state: s, bell: false });
});

test("marks: none when idle, a spinner frame while working, hourglass while waiting, red dot when done", () => {
	assert.equal(markFor(INITIAL, 0), null);
	assert.equal(markFor(working, 0), "⠋");
	assert.equal(markFor(working, 11), "⠙");
	assert.equal(markFor(waiting, 0), "⏳");
	assert.equal(markFor(done, 0), "🔴");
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
	for (const s of ["\x1b[A", "\x1bOB", "\x1b[<0;10;5M", "\x1b]11;rgb:0000/0000/0000\x07", "\x1bP", "\x03"])
		assert.equal(isMeaningfulInput(s), false, JSON.stringify(s));
});

// -- prompts and configuration

const open = (s: TitleState): TitleState => ({ ...s, promptOpen: true });
const bellWith = (over: Partial<typeof DEFAULT_CONFIG.bell>) => ({ ...DEFAULT_CONFIG.bell, ...over });

test("a prompt opening marks the prompt open and rings, in any phase", () => {
	for (const s of [INITIAL, working, waiting, done])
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
	assert.deepEqual(step(open(waiting), { type: "start" }), { state: open(working), bell: false });
	assert.deepEqual(step(open(working), { type: "settled", aborted: false, running: 1 }), { state: open(waiting), bell: false });
	assert.deepEqual(step(open(working), { type: "settled", aborted: false, running: 0 }), { state: open(done), bell: true });
});

test("input acknowledges the red dot but keeps an open prompt", () => {
	assert.deepEqual(step(open(done), { type: "input" }), { state: open(INITIAL), bell: false });
});

test("polls keep an open prompt: running, quiet and quiet-to-done", () => {
	assert.deepEqual(step(open(waiting), { type: "poll", running: 1 }), { state: open(waiting), bell: false });
	const quiet = step(open(waiting), { type: "poll", running: 0 });
	assert.deepEqual(quiet, { state: { ...open(waiting), quietPolls: 1 }, bell: false });
	assert.deepEqual(step({ ...open(waiting), quietPolls: QUIET_POLLS - 1 }, { type: "poll", running: 0 }), { state: open(done), bell: true });
});

test("bell.done = false: settling and the last subagent stopping stay silent", () => {
	const b = bellWith({ done: false });
	assert.deepEqual(step(working, { type: "settled", aborted: false, running: 0 }, b), { state: done, bell: false });
	assert.deepEqual(step({ ...waiting, quietPolls: QUIET_POLLS - 1 }, { type: "poll", running: 0 }, b), { state: done, bell: false });
});

test("bell.waiting = true rings when main settles while subagents run, aborted or not", () => {
	for (const aborted of [false, true])
		assert.deepEqual(step(working, { type: "settled", aborted, running: 1 }, bellWith({ waiting: true })), { state: waiting, bell: true });
});

test("the prompt mark beats the spinner and the red dot", () => {
	assert.equal(markFor(open(working), 3), "❓");
	assert.equal(markFor(open(done), 0), "❓");
	assert.equal(markFor(open(INITIAL), 0), "❓");
});

test("empty marks: an empty prompt mark shows the phase mark, an empty phase mark shows none", () => {
	const marks = { ...DEFAULT_CONFIG.marks, prompt: "", working: [], done: "" };
	assert.equal(markFor(open(waiting), 0, marks), "⏳");
	assert.equal(markFor(working, 5, marks), null);
	assert.equal(markFor(done, 0, marks), null);
	assert.equal(markFor(waiting, 0, { ...DEFAULT_CONFIG.marks, waiting: "W" }), "W");
});
