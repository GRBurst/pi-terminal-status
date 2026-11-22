// Run: node --test extensions/terminal-status/*.test.ts (Node >= 23.6 strips the types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG, parseConfig } from "./config.ts";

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
	const r = parseConfig({ bell: { done: "no" }, marks: { working: [1], waiting: 3 } });
	assert.deepEqual(r.config, DEFAULT_CONFIG);
	assert.equal(r.warnings.length, 3);
	assert.match(r.warnings.join("\n"), /bell\.done/);
	assert.match(r.warnings.join("\n"), /marks\.working must be an array of strings/);
	assert.match(r.warnings.join("\n"), /marks\.waiting/);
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
