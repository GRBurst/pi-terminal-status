// Run: node --test extensions/terminal-status/*.test.ts (Node >= 23.6 strips the types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { type Config, DEFAULT_CONFIG } from "./config.ts";
import { createRuntime, POLL_MS, SPIN_MS, watchFocusIn } from "./runtime.ts";
import { animated, polls, type TitleEvent } from "./state.ts";

/** Interval timers on a virtual clock; records how many were ever active at once. */
function fakeTimers() {
	let now = 0;
	let nextId = 0;
	let maxActive = 0;
	const active = new Map<number, { fn: () => void; ms: number; due: number }>();
	return {
		active,
		get maxActive() {
			return maxActive;
		},
		setInterval(fn: () => void, ms: number) {
			active.set(++nextId, { fn, ms, due: now + ms });
			maxActive = Math.max(maxActive, active.size);
			return nextId;
		},
		clearInterval(h: unknown) {
			active.delete(h as number);
		},
		/** The intervals' periods, e.g. [125]. */
		periods: () => [...active.values()].map((t) => t.ms),
		advance(ms: number) {
			const end = now + ms;
			for (;;) {
				let first: [number, { fn: () => void; ms: number; due: number }] | undefined;
				for (const e of active) if (e[1].due <= end && (!first || e[1].due < first[1].due)) first = e;
				if (!first) break;
				now = first[1].due;
				first[1].due += first[1].ms;
				first[1].fn();
			}
			now = end;
		},
	};
}

function setup(over: { config?: Config; animate?: boolean; running?: number } = {}) {
	const timers = fakeTimers();
	const titles: string[] = [];
	const world = { running: over.running ?? 0, polls: 0, bells: 0 };
	const config = over.config ?? DEFAULT_CONFIG;
	const rt = createRuntime({
		config,
		animate: over.animate ?? true,
		timers,
		setTitle: (t) => titles.push(t),
		ringBell: () => world.bells++,
		runningSubagents: () => {
			world.polls++;
			return world.running;
		},
		renderTitle: (mark) => `${mark ?? ""}|t`,
	});
	return { rt, timers, titles, world, config };
}

const start: TitleEvent = { type: "start" };
const settled = (running = 0, aborted = false): TitleEvent => ({ type: "settled", aborted, running });
const fail: TitleEvent = { type: "assistant_end", stopReason: "error" };

/** A small seeded PRNG (mulberry32), so a failing sequence can be replayed. */
function prng(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const RANDOM_EVENTS: TitleEvent[] = [
	start,
	settled(0),
	settled(2),
	settled(0, true),
	settled(1, true),
	fail,
	{ type: "assistant_end", stopReason: "stop" },
	{ type: "prompt_start", kind: "confirm" },
	{ type: "prompt_end" },
	{ type: "seen" },
];

function randomRun(seed: number, opts: Parameters<typeof setup>[0], each: (s: ReturnType<typeof setup>) => void) {
	const rnd = prng(seed);
	const s = setup(opts);
	for (let i = 0; i < 300; i++) {
		const r = rnd();
		if (r < 0.1) s.world.running = Math.floor(rnd() * 3);
		else if (r < 0.35) s.timers.advance(Math.floor(rnd() * 2500));
		else s.rt.dispatch(RANDOM_EVENTS[Math.floor(rnd() * RANDOM_EVENTS.length)]);
		each(s);
	}
}

test("at most one timer over any event sequence", () => {
	const configs: Config[] = [
		DEFAULT_CONFIG,
		{ ...DEFAULT_CONFIG, marks: { ...DEFAULT_CONFIG.marks, working: ["⠋"], subagents: { frames: ["⏳"], count: false } } },
	];
	for (let seed = 1; seed <= 40; seed++)
		for (const config of configs)
			for (const animate of [true, false])
				randomRun(seed, { config, animate }, ({ rt, timers }) => {
					assert.ok(timers.active.size <= 1, `seed ${seed}`);
					// And exactly the timer the shown state needs.
					const want = animate && animated(rt.state(), config.marks) ? [SPIN_MS] : polls(rt.state(), config.marks) ? [POLL_MS] : [];
					assert.deepEqual(timers.periods(), want, `seed ${seed} ${JSON.stringify(rt.state())}`);
				});
});

test("no timer when idle, done, error or prompt is shown", () => {
	const { rt, timers } = setup();
	assert.deepEqual(timers.periods(), []);
	rt.dispatch(start);
	rt.dispatch(settled(0)); // done
	assert.deepEqual(timers.periods(), []);
	rt.seen("submit"); // idle
	assert.deepEqual(timers.periods(), []);
	rt.dispatch(start);
	rt.dispatch(fail);
	rt.dispatch(settled(0)); // error
	assert.deepEqual(timers.periods(), []);
	const p = setup();
	p.rt.dispatch({ type: "prompt_start", kind: "confirm" });
	assert.deepEqual(p.timers.periods(), []);
});

test("spinner ticks every 125 ms and polls every 8th tick", () => {
	const { rt, timers, titles, world } = setup({ running: 2 });
	rt.dispatch(start);
	assert.deepEqual(timers.periods(), [SPIN_MS]);
	assert.equal(SPIN_MS, 125);
	assert.deepEqual(titles, ["⠋|t"]);
	timers.advance(7 * SPIN_MS);
	assert.equal(world.polls, 0);
	assert.equal(titles.length, 8);
	timers.advance(SPIN_MS);
	assert.equal(world.polls, 1);
	assert.equal(titles.length, 9);
	assert.equal(titles.at(-1), "⠇ 2|t"); // frame 8, and the poll's count
	timers.advance(1000);
	assert.equal(world.polls, 2);
});

test("waiting with a static mark polls once a second; done + bell after two quiet polls", () => {
	const config = { ...DEFAULT_CONFIG, marks: { ...DEFAULT_CONFIG.marks, subagents: { frames: ["⏳"], count: false } } };
	const { rt, timers, titles, world } = setup({ config });
	rt.dispatch(start);
	world.running = 1;
	rt.dispatch(settled(1));
	assert.deepEqual(timers.periods(), [POLL_MS]);
	assert.equal(titles.at(-1), "⏳|t");
	timers.advance(POLL_MS);
	assert.equal(world.polls, 1);
	world.running = 0;
	timers.advance(POLL_MS);
	assert.equal(world.bells, 0);
	timers.advance(POLL_MS - 1);
	assert.equal(world.bells, 0);
	timers.advance(1);
	assert.equal(world.bells, 1);
	assert.equal(titles.at(-1), "🔔|t");
	assert.deepEqual(timers.periods(), []);
});

test("consecutive title writes always differ", () => {
	for (let seed = 1; seed <= 40; seed++) {
		let seen = 0;
		randomRun(seed, {}, ({ titles }) => {
			for (; seen < titles.length; seen++) if (seen > 0) assert.notEqual(titles[seen], titles[seen - 1], `seed ${seed}`);
		});
	}
});

test("redraw(true) rewrites the title even if unchanged (pi wrote its own)", () => {
	const { rt, titles } = setup();
	rt.dispatch(start);
	rt.redraw();
	assert.equal(titles.length, 1);
	rt.redraw(true);
	assert.deepEqual(titles, ["⠋|t", "⠋|t"]);
});

test("rpc (animate:false) never starts the 125 ms timer", () => {
	for (let seed = 1; seed <= 20; seed++)
		randomRun(seed, { animate: false }, ({ timers }) => assert.ok(!timers.periods().includes(SPIN_MS), `seed ${seed}`));
	const { rt, titles, timers } = setup({ animate: false });
	rt.dispatch(start);
	assert.deepEqual(titles, ["⠋|t"]);
	assert.deepEqual(timers.periods(), [POLL_MS]); // the count needs polls
});

test("bells ring as step decides", () => {
	const { rt, world } = setup();
	rt.dispatch(start);
	rt.dispatch(settled(0));
	assert.equal(world.bells, 1);
	rt.dispatch(start);
	rt.dispatch(settled(0, true));
	assert.equal(world.bells, 1);
});

test("seen sources follow the seen config; a submit always counts", () => {
	const cases: [Config["seen"], "keystroke" | "focus" | "submit", boolean][] = [
		[{ onKeystroke: true, onFocus: true }, "keystroke", true],
		[{ onKeystroke: true, onFocus: true }, "focus", true],
		[{ onKeystroke: false, onFocus: true }, "keystroke", false],
		[{ onKeystroke: true, onFocus: false }, "focus", false],
		[{ onKeystroke: false, onFocus: false }, "submit", true],
	];
	for (const [seen, src, clears] of cases) {
		const { rt } = setup({ config: { ...DEFAULT_CONFIG, seen } });
		rt.dispatch(start);
		rt.dispatch(settled(0));
		rt.seen(src);
		assert.equal(rt.state().phase, clears ? "idle" : "done", `${JSON.stringify(seen)} ${src}`);
	}
});

test("dispose clears the timer; later events do nothing", () => {
	const { rt, timers, titles, world } = setup({ running: 1 });
	rt.dispatch(start);
	rt.dispose();
	assert.deepEqual(timers.periods(), []);
	const n = titles.length;
	rt.dispatch(settled(0));
	rt.seen("submit");
	rt.redraw(true);
	timers.advance(5000);
	assert.equal(titles.length, n);
	assert.equal(world.bells, 0);
	assert.deepEqual(timers.periods(), []);
});

test("ESC[I is detected, also split across chunks; ESC[O is not", () => {
	const stdin = new EventEmitter();
	let focus = 0;
	const stop = watchFocusIn(stdin, () => focus++);
	stdin.emit("data", Buffer.from("\x1b[I"));
	assert.equal(focus, 1);
	stdin.emit("data", "abc\x1b");
	stdin.emit("data", "[");
	stdin.emit("data", "Ixyz");
	assert.equal(focus, 2);
	stdin.emit("data", "\x1b[");
	stdin.emit("data", "I\x1b[I");
	assert.equal(focus, 4);
	stdin.emit("data", "\x1b[O");
	stdin.emit("data", "[I");
	stdin.emit("data", "I");
	assert.equal(focus, 4);
	stop();
	assert.equal(stdin.listenerCount("data"), 0);
	stdin.emit("data", "\x1b[I");
	assert.equal(focus, 4);
});
