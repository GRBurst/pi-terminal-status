# pi-terminal-status

A [pi](https://pi.dev) extension that shows the agent's state in the terminal title and rings the
terminal bell when pi needs you. It knows about
[actor-subagents](https://github.com/fdietze/pi-actor-subagents)' background agents (via
`globalThis.__subagentsApi_v1`), so it does not call you back while main only waits for them.

Title: `{mark} π - {session} - {cwd}` (pi's own format plus a mark).

| Mark | State | Bell (default) |
|---|---|---|
| `⠋⠙⠹…` spinner | main runs | no |
| `⏳` | main settled, but a subagent still runs (its result wakes main) | no (`bell.waiting`) |
| `🔴` | main settled and nothing runs: you are needed | yes (`bell.done`) |
| `❓` | an extension prompt (select / confirm / input / editor / custom) is open | yes (`bell.prompt`), never for `custom` |
| none | idle, or the red dot was acknowledged by a keystroke or a submitted prompt | – |

Bell rules:

- Rings on pi's final idle signal (`agent_settled`), never on `turn_end` or `agent_end`
  (pi may still retry, compact or continue with queued messages).
- No bell right after Escape (you are at the keyboard), but one when subagents were still
  running and the last one finishes later.
- `⏳` → `🔴` once two polls in a row (1 s apart) find no running subagent.
- Custom prompts show `❓` but do not ring: the question tool rings by itself.
- The prompt mark wins over the phase mark while a prompt is open.
- TUI mode only; the BEL goes to stderr.

## Configuration

Optional: `~/.pi/agent/terminal-status.json` (`$PI_CODING_AGENT_DIR/terminal-status.json` if
set), read at every session start (`/reload` picks up edits). It holds overrides only; each
field is validated on its own, and unknown or invalid keys are reported and ignored. Defaults:

```json
{
  "bell": { "done": true, "waiting": false, "prompt": true },
  "marks": {
    "working": ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
    "waiting": "⏳",
    "done": "🔴",
    "prompt": "❓"
  }
}
```

An empty mark (`""`, or `[]` for `working`) shows no mark for that state.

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

tmux (pass the title to the outer terminal and make the bell visible):

```tmux
set -g set-titles on
set -g set-titles-string '#T'
set -g allow-set-title on
setw -g monitor-bell on
set -g bell-action any
set -g visual-bell both
```

Windows Terminal: set the profile's `"bellStyle"` to `"audible"` or `"all"`, and keep
`"suppressApplicationTitle"` off (`false`), otherwise the tab ignores the title.
VS Code: `accessibility.signals.terminalBell`.

## Tests

```bash
node --test extensions/terminal-status/*.test.ts   # or: npm test
```

Node ≥ 22.18 (type stripping on by default). The tests cover the pure parts (`state.ts`,
`config.ts`) and need no dependencies.

## Credits

- A rewrite of [pi-title-status](https://github.com/waqiju/pi-title-status) 0.2.1 by waqiju
  (MIT; see `LICENSE`): title format, spinner, keystroke filter, red dot and bell.
- The prompt bell idea comes from [pi-tmux-bell](https://github.com/satyam-mishra-pce/pi-tmux-bell)
  by satyam-mishra-pce (MIT).

## License

MIT, see [LICENSE](LICENSE).
