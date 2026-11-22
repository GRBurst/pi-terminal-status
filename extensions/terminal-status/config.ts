// terminal-status' settings: ~/.pi/agent/terminal-status.json (under PI_CODING_AGENT_DIR if set).
// The defaults live here only; the file (hand-written or generated, e.g. by Nix) holds overrides. Each field
// is parsed on its own, so one typo costs that field, not the whole file, and is reported.

export type PromptKind = "select" | "confirm" | "input" | "editor" | "custom";

/** Which events ring the bell. */
export interface BellConfig {
	done: boolean; // main settled and no subagent runs
	waiting: boolean; // main settled while subagents still run
	prompt: boolean; // an extension prompt opened (never for kind "custom", see state.ts)
}

/** Title marks; an empty one ("" or []) means no mark for that state. */
export interface Marks {
	working: string[]; // spinner frames
	waiting: string;
	done: string;
	prompt: string;
}

export interface Config {
	bell: BellConfig;
	marks: Marks;
}

export const DEFAULT_CONFIG: Config = {
	bell: { done: true, waiting: false, prompt: true },
	marks: { working: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], waiting: "⏳", done: "🔴", prompt: "❓" },
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What each field accepts, and how the warning names it. */
const FIELDS = {
	bell: {
		done: ["a boolean", (v: unknown) => typeof v === "boolean"],
		waiting: ["a boolean", (v: unknown) => typeof v === "boolean"],
		prompt: ["a boolean", (v: unknown) => typeof v === "boolean"],
	},
	marks: {
		working: ["an array of strings", (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string")],
		waiting: ["a string", (v: unknown) => typeof v === "string"],
		done: ["a string", (v: unknown) => typeof v === "string"],
		prompt: ["a string", (v: unknown) => typeof v === "string"],
	},
} as const;

type Section = keyof typeof FIELDS;

export function parseConfig(raw: unknown): { config: Config; warnings: string[] } {
	// One level of copies: the overrides go into these, never into DEFAULT_CONFIG.
	const config: Config = { bell: { ...DEFAULT_CONFIG.bell }, marks: { ...DEFAULT_CONFIG.marks } };
	const warnings: string[] = [];
	if (!isObj(raw)) return { config, warnings: ["terminal-status: the settings must be a JSON object; using the defaults"] };
	for (const [section, value] of Object.entries(raw)) {
		// Own keys only: "constructor" or "toString" must not pass as fields.
		if (!Object.hasOwn(FIELDS, section)) {
			warnings.push(`terminal-status: unknown key ${section}`);
			continue;
		}
		const fields = FIELDS[section as Section] as Record<string, readonly [string, (v: unknown) => boolean]>;
		if (!isObj(value)) {
			warnings.push(`terminal-status: ${section} must be an object; using its defaults`);
			continue;
		}
		const target = config[section as Section] as unknown as Record<string, unknown>;
		for (const [key, v] of Object.entries(value)) {
			const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
			if (!field) warnings.push(`terminal-status: unknown key ${section}.${key}`);
			else if (!field[1](v)) warnings.push(`terminal-status: ${section}.${key} must be ${field[0]}; using the default`);
			else target[key] = v;
		}
	}
	return { config, warnings };
}
