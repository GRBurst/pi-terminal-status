# pi-terminal-status

A [pi](https://pi.dev) extension that shows the agent's state in the terminal title and rings the
terminal bell when pi needs you. It knows about
[actor-subagents](https://github.com/fdietze/pi-actor-subagents)' background agents (via
`globalThis.__subagentsApi_v1`), so it does not call you back while main only waits for them.

Title: `{mark} π - {session} - {cwd}` (pi's own format plus a mark).

The first state that applies decides the mark (all marks and bells are configurable):

| Mark | State | Bell (default) |
|---|---|---|
| `❓` | an extension prompt (select / confirm / input / editor / custom) is open | yes (`bell.prompt`), never for `custom` |
| `⚠️` | main's run failed (its last assistant message stopped with `error` or `length`, e.g. an API failure after the retries), until seen | yes (`bell.error`) |
| `⠋⠙⠹…` spinner, `⠋³` | main runs; the number of running subagents is appended | no |
| `⣾⣽⣻…` spinner + count, `⣾³` | main settled, but subagents still run (their results wake main) | no (`bell.waiting`) |
| `🔔` | main settled and nothing runs: your turn | yes (`bell.done`) |
| none (`marks.idle`) | idle, after Escape, or `🔔` / `⚠️` was seen | – |

Rules:

- Rings on pi's final idle signal (`agent_settled`), never on `turn_end` or `agent_end`
  (pi may still retry, compact or continue with queued messages).
- Escape: no mark and no bell (you are at the keyboard). If subagents still run, their spinner
  shows, and `🔔` with a bell follows once the last one finishes.
- `⣾` → `🔔` once two polls in a row (1 s apart) find no running subagent. Paused subagents do not count.
- `⚠️` stays through a later run that a subagent's message starts, and no `🔔` bell rings while it is unseen.
- Seen (clears `🔔` and `⚠️`): the first meaningful keystroke (`seen.onKeystroke`), the terminal
  gaining focus (`seen.onFocus`), or a submitted prompt (always).
- Custom prompts show `❓` but do not ring: the question tool rings by itself.
- An empty mark (`""`, or `[]` for the spinners) falls through to the next state's mark.
- TUI mode only for the spinner animation and the bell (BEL on stderr); in rpc mode the marks are
  written but do not spin. Nothing at all in print / json mode (e.g. actor-subagents' children).

### Focus-in

pi's default (fullscreen) TUI turns on terminal focus reporting (`ESC [ ? 1004 h`), but consumes
the focus-in reports (`ESC [ I`) before extensions see their input. So this extension adds a
passive `process.stdin` `data` listener that only looks for `ESC [ I`: it never consumes or changes
input, is removed on `session_shutdown`, and is inert where pi does not enable focus reporting
(regular `tuiMode`). It relies on pi internals; if pi changes them, focus-in silently stops
counting as seen (keystrokes still do). In tmux it needs `set -g focus-events on`.

## Configuration

Optional: `~/.pi/agent/terminal-status.json` (`$PI_CODING_AGENT_DIR/terminal-status.json` if
set), read at every session start (`/reload` picks up edits). It holds overrides only; each
field is validated on its own, and unknown or invalid keys are reported and ignored. Defaults (0.2.0):

```json
{
  "bell": { "done": true, "error": true, "waiting": false, "prompt": true },
  "marks": {
    "working": ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
    "subagents": { "frames": ["⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"], "count": true },
    "prompt": "❓",
    "error": "⚠️",
    "done": "🔔",
    "idle": ""
  },
  "seen": { "onKeystroke": true, "onFocus": true }
}
```

`marks.subagents.count` appends the number of running subagents to both spinners as superscript
digits (`⣾³`; 10 and more show as `⣾⁹⁺`), apart from the title and tmux's window number. A spinner with
one frame (e.g. `"working": ["⠋"]`) is a static mark and needs no animation timer.

From 0.1: `marks.waiting` is ignored with a warning (use `marks.subagents.frames`, e.g. `["⏳"]`);
the old defaults `🔴` and Escape's red dot are gone (`"done": "🔴"` brings the dot back).

## CPU

One interval at most: 125 ms while a spinner with several frames is shown (TUI), 1 s while the
subagents must be polled (main waits for them, or main runs and the count is shown; an in-memory
`list()`), none otherwise. The title is written only when it changes, and pi's TUI is never
re-rendered for it. Measured (Node 24, `scripts/`):

| | CPU |
|---|---|
| `node scripts/cpu-bench.ts idle` | 0.04 % |
| `node scripts/cpu-bench.ts working` (8 title writes/s) | 0.16 % |
| `node scripts/cpu-bench.ts subagents` (8 title writes/s, 1 poll/s) | 0.17 % |
| live pi, idle 30 s (`scripts/pi-cpu.sh <pid>`) | 0.0–0.2 % |
| live pi during a `sleep 45` tool call, default spinner | 1.6–2.2 % |
| the same with `"working": ["⠋"]` (no timer) | 2.6 % |

Live, pi's own "Working" animation dominates; the spinner's share is within the noise. tmux redraws
its status line for each spinning window (tmux server 1.6 % vs 0.5 % with a static mark, with
the window list below and one attached client).

## Install

```bash
pi install git:github.com/GRBurst/pi-terminal-status
# or try it once:
pi -e git:github.com/GRBurst/pi-terminal-status
```

Nix: the extension is the plain directory `extensions/terminal-status/` (entry `index.ts`, no
runtime dependencies), so point any pi extension option at it, e.g. with a non-flake input
`pi-terminal-status = { url = "github:GRBurst/pi-terminal-status"; flake = false; };`:

```nix
path = "${inputs.pi-terminal-status}/extensions/terminal-status";
```

## Terminal notes

tmux (pass the title to the outer terminal, make the bell visible, see focus-in):

```tmux
set -g set-titles on
set -g set-titles-string '#T'
set -g allow-set-title on
set -g focus-events on
setw -g monitor-bell on
set -g bell-action any
set -g visual-bell both
```

Each window's pi mark in the window list, so other pi sessions that wait for you are visible. Pure
formats on the window's active pane title (`{mark} π - …`), no subprocesses; windows without a
mark (shells, editors, idle pi) show as before:

```tmux
set -g @pi-mark '#{?#{m/r:^.+ π( - |$),#{pane_title}},#{s/^(.+) π( - .*)?$/\1/:pane_title} ,}'
setw -g window-status-format '#{E:@pi-mark}#I:#W#{?window_flags,#{window_flags}, }'
setw -g window-status-current-format '#{E:@pi-mark}#I:#W#{?window_flags,#{window_flags}, }'
```

Windows Terminal: set the profile's `"bellStyle"` to `"audible"` or `"all"`, and keep
`"suppressApplicationTitle"` off (`false`), otherwise the tab ignores the title.
VS Code: `accessibility.signals.terminalBell`.

## Tests

```bash
node --test extensions/terminal-status/*.test.ts   # or: npm test
```

Node ≥ 22.18 (type stripping on by default). The tests cover the SDK-free parts (`state.ts`,
`config.ts`, `runtime.ts` with fake timers) and need no dependencies.

## Credits

- A rewrite of [pi-title-status](https://github.com/waqiju/pi-title-status) 0.2.1 by waqiju
  (MIT; see `LICENSE`): title format, spinner, keystroke filter, done mark and bell.
- The prompt bell idea comes from [pi-tmux-bell](https://github.com/satyam-mishra-pce/pi-tmux-bell)
  by satyam-mishra-pce (MIT).

## License

MIT, see [LICENSE](LICENSE).
