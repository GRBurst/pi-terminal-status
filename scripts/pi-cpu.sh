#!/usr/bin/env bash
# CPU of one process over a window: utime+stime from /proc/<pid>/stat, as % of one core.
# Usage: scripts/pi-cpu.sh <pid> [seconds=30]
set -euo pipefail
pid=${1:?usage: pi-cpu.sh <pid> [seconds]}
secs=${2:-30}
ticks() { local s; s=$(<"/proc/$pid/stat"); s=${s##*) }; read -ra f <<<"$s"; echo $((f[11] + f[12])); }
hz=$(getconf CLK_TCK)
a=$(ticks); sleep "$secs"; b=$(ticks)
awk -v d=$((b - a)) -v hz="$hz" -v s="$secs" -v pid="$pid" 'BEGIN { printf "pid %s: %.2f%% CPU over %ss (%d ticks)\n", pid, 100 * d / hz / s, s, d }'
