// CPU of terminal-status' timer path alone: the real runtime with real timers, the title (OSC 0,
// as pi's setTitle writes it) going to /dev/null, the subagents faked.
// Usage: node scripts/cpu-bench.ts <idle|working|subagents> [seconds=30]
import { closeSync, openSync, writeSync } from "node:fs";
import { DEFAULT_CONFIG } from "../extensions/terminal-status/config.ts";
import { createRuntime } from "../extensions/terminal-status/runtime.ts";
import { formatTitle } from "../extensions/terminal-status/state.ts";

const mode = process.argv[2];
const secs = Number(process.argv[3] ?? 30);
if (!["idle", "working", "subagents"].includes(mode) || !(secs > 0)) {
	console.error("usage: node scripts/cpu-bench.ts <idle|working|subagents> [seconds]");
	process.exit(2);
}

const fd = openSync("/dev/null", "w");
let writes = 0;
let polls = 0;
const rt = createRuntime({
	config: DEFAULT_CONFIG,
	animate: true,
	timers: { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>) },
	setTitle: (t) => {
		writes++;
		writeSync(fd, `\x1b]0;${t}\x07`);
	},
	ringBell: () => {},
	runningSubagents: () => {
		polls++;
		return mode === "idle" ? 0 : 2;
	},
	renderTitle: (mark) => formatTitle(mark, "bench", "pi-terminal-status"),
});

if (mode !== "idle") rt.dispatch({ type: "start" });
if (mode === "subagents") rt.dispatch({ type: "settled", aborted: false, running: 2 });
// Keeps the process alive in idle mode, where the runtime has no timer.
const keepAlive = setInterval(() => {}, 1 << 30);

const t0 = process.hrtime.bigint();
const c0 = process.cpuUsage();
const w0 = writes;
setTimeout(() => {
	const c = process.cpuUsage(c0);
	const wall = Number(process.hrtime.bigint() - t0) / 1e9;
	const cpu = (100 * (c.user + c.system)) / 1e6 / wall;
	console.log(`${mode}: ${cpu.toFixed(3)}% CPU over ${wall.toFixed(1)}s, ${((writes - w0) / wall).toFixed(1)} title writes/s, ${polls} polls`);
	rt.dispose();
	clearInterval(keepAlive);
	closeSync(fd);
}, secs * 1000);
