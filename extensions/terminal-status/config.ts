// terminal-status' settings: ~/.pi/agent/terminal-status.json (under PI_CODING_AGENT_DIR if set).
// The defaults live here only; the file (hand-written or generated, e.g. by Nix) holds overrides. Each field
// is parsed on its own, so one typo costs that field, not the whole file, and is reported.

export type PromptKind = "select" | "confirm" | "input" | "editor" | "custom";

/** Which events ring the bell. */
export interface BellConfig {
	done: boolean; // main settled and no subagent runs
	error: boolean; // main's run failed (stop reason error or length)
	waiting: boolean; // main settled while subagents still run
	prompt: boolean; // an extension prompt opened (never for kind "custom", see state.ts)
}

/** Title marks; an empty one ("" or []) means no mark for that state. */
export interface Marks {
	working: string[]; // spinner frames while main runs
	subagents: { frames: string[]; count: boolean }; // spinner while only subagents run; count appended to both spinners
	prompt: string;
	error: string;
	done: string;
	idle: string;
}

/** What clears 🔔 and ⚠️ (a submitted prompt always does). */
export interface SeenConfig {
	onKeystroke: boolean;
	onFocus: boolean; // terminal focus-in (ESC [ I)
}

export interface Config {
	bell: BellConfig;
	marks: Marks;
	seen: SeenConfig;
}

export const DEFAULT_CONFIG: Config = {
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
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

type Leaf = readonly [string, (v: unknown) => boolean];
interface Schema {
	[key: string]: Leaf | Schema;
}

const bool: Leaf = ["a boolean", (v) => typeof v === "boolean"];
const str: Leaf = ["a string", (v) => typeof v === "string"];
const strings: Leaf = ["an array of strings", (v) => Array.isArray(v) && v.every((x) => typeof x === "string")];

/** What each field accepts, and how the warning names it; the same tree as DEFAULT_CONFIG. */
export const SCHEMA: Schema = {
	bell: { done: bool, error: bool, waiting: bool, prompt: bool },
	marks: { working: strings, subagents: { frames: strings, count: bool }, prompt: str, error: str, done: str, idle: str },
	seen: { onKeystroke: bool, onFocus: bool },
};

/** Keys of older versions: reported with their replacement and ignored. */
const REPLACED: Record<string, string> = {
	"marks.waiting": "terminal-status: marks.waiting was replaced by marks.subagents.frames in 0.2.0; ignored",
};

function merge(schema: Schema, value: Record<string, unknown>, target: Record<string, unknown>, pre: string, warnings: string[]): void {
	for (const [key, v] of Object.entries(value)) {
		const p = pre + key;
		// Own keys only: "constructor" or "toString" must not pass as fields.
		const field = Object.hasOwn(schema, key) ? schema[key] : undefined;
		if (!field) warnings.push(Object.hasOwn(REPLACED, p) ? REPLACED[p] : `terminal-status: unknown key ${p}`);
		else if (!Array.isArray(field)) {
			if (isObj(v)) merge(field as Schema, v, target[key] as Record<string, unknown>, `${p}.`, warnings);
			else warnings.push(`terminal-status: ${p} must be an object; using its defaults`);
		} else if (!field[1](v)) warnings.push(`terminal-status: ${p} must be ${field[0]}; using the default`);
		else target[key] = v;
	}
}

export function parseConfig(raw: unknown): { config: Config; warnings: string[] } {
	// A deep copy: the overrides go into it, never into DEFAULT_CONFIG.
	const config = structuredClone(DEFAULT_CONFIG);
	const warnings: string[] = [];
	if (!isObj(raw)) return { config, warnings: ["terminal-status: the settings must be a JSON object; using the defaults"] };
	merge(SCHEMA, raw, config as unknown as Record<string, unknown>, "", warnings);
	return { config, warnings };
}
