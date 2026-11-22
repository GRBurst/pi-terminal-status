// Run: node --test extensions/terminal-status/*.test.ts (Node >= 23.6 strips the types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG, parseConfig, SCHEMA } from "./config.ts";

test("an empty object yields the defaults without warnings", () => {
	assert.deepEqual(parseConfig({}), { config: DEFAULT_CONFIG, warnings: [] });
});

test("a non-object yields the defaults and one warning", () => {
	for (const raw of [undefined, null, 42, []]) {
		const r = parseConfig(raw);
		assert.deepEqual(r.config, DEFAULT_CONFIG, JSON.stringify(raw));
		assert.equal(r.warnings.length, 1, JSON.stringify(raw));
	}
});

test("one override changes only that field", () => {
	const r = parseConfig({ bell: { done: false } });
	assert.deepEqual(r.config, { ...DEFAULT_CONFIG, bell: { ...DEFAULT_CONFIG.bell, done: false } });
	assert.deepEqual(r.warnings, []);
});

test("a wrong type falls back to that field's default, one warning each", () => {
	const r = parseConfig({ bell: { done: "no" }, marks: { working: [1], done: 3 } });
	assert.deepEqual(r.config, DEFAULT_CONFIG);
	assert.equal(r.warnings.length, 3);
	assert.match(r.warnings.join("\n"), /bell\.done/);
	assert.match(r.warnings.join("\n"), /marks\.working must be an array of strings/);
	assert.match(r.warnings.join("\n"), /marks\.done/);
});

test("unknown keys warn by their path (typos)", () => {
	const r = parseConfig({ bel: {}, marks: { dne: "" } });
	assert.deepEqual(r.config, DEFAULT_CONFIG);
	assert.equal(r.warnings.length, 2);
	assert.match(r.warnings[0], /\bbel\b/);
	assert.match(r.warnings[1], /marks\.dne/);
});

test("a section that is not an object falls back whole, one warning", () => {
	const r = parseConfig({ bell: 5 });
	assert.deepEqual(r.config, DEFAULT_CONFIG);
	assert.equal(r.warnings.length, 1);
});

test("empty marks are valid: they mean no mark for that state", () => {
	const r = parseConfig({ marks: { prompt: "", working: [] } });
	assert.deepEqual(r.config.marks, { ...DEFAULT_CONFIG.marks, prompt: "", working: [] });
	assert.deepEqual(r.warnings, []);
});

test("inherited property names are unknown keys, not fields", () => {
	for (const raw of [{ constructor: 1 }, { bell: { toString: true } }, { marks: { constructor: { name: 1 } } }]) {
		const r = parseConfig(raw);
		assert.deepEqual(r.config, DEFAULT_CONFIG, JSON.stringify(raw));
		assert.equal(r.warnings.length, 1, JSON.stringify(raw));
		assert.match(r.warnings[0], /unknown key/, JSON.stringify(raw));
	}
});

// -- 0.2.0

test("the schema and the defaults describe the same leaves", () => {
	const leaves = (o: object, isLeaf: (v: unknown) => boolean, pre = ""): string[] =>
		Object.entries(o).flatMap(([k, v]) => (isLeaf(v) ? [pre + k] : leaves(v as object, isLeaf, `${pre}${k}.`)));
	const schemaLeaves = leaves(SCHEMA, (v) => Array.isArray(v));
	const defaultLeaves = leaves(DEFAULT_CONFIG, (v) => typeof v !== "object" || Array.isArray(v));
	assert.deepEqual(schemaLeaves.sort(), defaultLeaves.sort());
	for (const p of schemaLeaves) {
		const get = (o: unknown) => p.split(".").reduce((a, k) => (a as Record<string, unknown>)[k], o);
		assert.equal((get(SCHEMA) as [string, (v: unknown) => boolean])[1](get(DEFAULT_CONFIG)), true, p);
	}
});

test("0.2.0 defaults", () => {
	assert.deepEqual(DEFAULT_CONFIG, {
		bell: { done: true, error: true, waiting: false, prompt: true },
		marks: {
			working: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
			subagents: { frames: ["⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"], count: true },
			prompt: "❓",
			error: "⚠️",
			done: "🔔",
			idle: "",
		},
		seen: { onKeystroke: true, onFocus: true },
	});
});

test("marks.waiting (0.1) warns that it was replaced and is ignored", () => {
	const r = parseConfig({ marks: { waiting: "⏳" } });
	assert.deepEqual(r.config, DEFAULT_CONFIG);
	assert.deepEqual(r.warnings, ["terminal-status: marks.waiting was replaced by marks.subagents.frames in 0.2.0; ignored"]);
});

test("marks.subagents is validated per field", () => {
	const r = parseConfig({ marks: { subagents: { frames: ["x"], count: "yes", spin: 1 } }, seen: { onFocus: false } });
	assert.deepEqual(r.config, {
		...DEFAULT_CONFIG,
		marks: { ...DEFAULT_CONFIG.marks, subagents: { ...DEFAULT_CONFIG.marks.subagents, frames: ["x"] } },
		seen: { ...DEFAULT_CONFIG.seen, onFocus: false },
	});
	assert.equal(r.warnings.length, 2);
	assert.match(r.warnings[0], /marks\.subagents\.count must be a boolean/);
	assert.match(r.warnings[1], /unknown key marks\.subagents\.spin/);
	const whole = parseConfig({ marks: { subagents: 3 } });
	assert.deepEqual(whole.config, DEFAULT_CONFIG);
	assert.match(whole.warnings.join(), /marks\.subagents must be an object/);
});

test("parsing never shares arrays or objects with DEFAULT_CONFIG", () => {
	const { config } = parseConfig({});
	config.marks.working.push("x");
	config.marks.subagents.count = false;
	assert.equal(DEFAULT_CONFIG.marks.working.length, 10);
	assert.equal(DEFAULT_CONFIG.marks.subagents.count, true);
});
