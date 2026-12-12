#!/bin/bash
# Start, stop or check liaison-daemon.mjs, the one background listener for every route, as a background
# process (nohup, no terminal).
#
#   MASSIFYAI_LIAISON_DAEMON_DIR=<wakes dir> MASSIFYAI_LIAISON_DAEMON_STATE=<state folder> liaison-daemon.sh start|stop|status|log
#   liaison-daemon.sh notify [on|off]     show or flip desktop banners (no restart needed)
#   MASSIFYAI_LIAISON_DAEMON_STATE=<state folder> liaison-daemon.sh status --stale-after 5m [--recheck-after 2m]
#       the health check: prints one line; exit 0 ok or recovered, 1 ALERT (new outage,
#       confirmed by a re-check), 2 still down and already alerted, 3 suspect (re-check pending)
#
# Required: MASSIFYAI_LIAISON_DAEMON_DIR (where it writes wake files: pending-wakes in the liaison folder, or a hub's file-relay inbox) and
# MASSIFYAI_LIAISON_DAEMON_STATE (the state folder, MASSIFYAI_LIAISON_STATE: one per liaison folder, every route's
# positions inside it). Neither has a default, so a test
# cannot reach the live wake files or state by leaving one out.
# Optional: MASSIFYAI_LIAISON_DAEMON_LABEL (the hub label), MASSIFYAI_LIAISON_DAEMON_CONFIG (the routing config, default
# liaison-daemon.config.json beside this script), MASSIFYAI_LIAISON_DAEMON_NOTIFY=1|0 (overrides the config's
# "notify" for a daemon started with it set).
#
# Files, both in the state folder: liaison-daemon.pid (the supervising shell's pid) and
# liaison-daemon.log (appended). client.mjs ignores files it does not know.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SELF="$HERE/$(basename "${BASH_SOURCE[0]}")"
cmd="${1:-status}"

need() { [ -n "${!1:-}" ] || { echo "liaison: set $1" >&2; exit 2; }; }
CONFIG="${MASSIFYAI_LIAISON_DAEMON_CONFIG:-$HERE/liaison-daemon.config.json}"

# The config's "notify" as on/off.
notify_state() {
  node -e 'const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(c.notify === true ? "on" : "off")' "$CONFIG"
}

if [ "$cmd" = notify ]; then
  case "${2:-}" in
    on|off)
      # Atomic: write a temp file beside the config, then rename. Every other key is kept.
      node -e '
        const fs = require("fs"), [file, v] = process.argv.slice(1);
        const c = JSON.parse(fs.readFileSync(file, "utf8"));
        c.notify = v === "on";
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + "\n");
        fs.renameSync(tmp, file);' "$CONFIG" "$2"
      echo "liaison: notify $(notify_state) ($CONFIG); takes effect on the next event" ;;
    "") echo "liaison: notify $(notify_state) ($CONFIG)" ;;
    *) echo "usage: liaison-daemon.sh notify [on|off]" >&2; exit 2 ;;
  esac
  exit 0
fi

need MASSIFYAI_LIAISON_DAEMON_STATE
PIDFILE="$MASSIFYAI_LIAISON_DAEMON_STATE/liaison-daemon.pid"
LOG="$MASSIFYAI_LIAISON_DAEMON_STATE/liaison-daemon.log"

# The pid in the pid file, only if that process is our supervising loop (not a reused pid).
ours() {
  local pid
  pid=$(cat "$PIDFILE" 2>/dev/null) || return 1
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  ps -o command= -p "$pid" 2>/dev/null | grep -q "liaison-daemon.sh _run" || return 1
  echo "$pid"
}

case "$cmd" in
  start)
    need MASSIFYAI_LIAISON_DAEMON_DIR
    if pid=$(ours); then echo "liaison: background listener already running (pid $pid)"; exit 0; fi
    mkdir -p "$MASSIFYAI_LIAISON_DAEMON_STATE"
    nohup bash "$SELF" _run </dev/null >>"$LOG" 2>&1 &
    echo $! >"$PIDFILE"
    echo "liaison: background listener started (pid $!); log $LOG"
    ;;
  _run)
    # The supervising loop: restarts the daemon if it ever exits (the daemon itself restarts
    # client.mjs). TERM stops the daemon, which stops client.mjs, then the loop.
    need MASSIFYAI_LIAISON_DAEMON_DIR
    args=(--inbox "$MASSIFYAI_LIAISON_DAEMON_DIR" --state "$MASSIFYAI_LIAISON_DAEMON_STATE")
    [ -n "${MASSIFYAI_LIAISON_DAEMON_LABEL:-}" ] && args+=(--label "$MASSIFYAI_LIAISON_DAEMON_LABEL")
    [ -n "${MASSIFYAI_LIAISON_DAEMON_CONFIG:-}" ] && args+=(--config "$MASSIFYAI_LIAISON_DAEMON_CONFIG")
    [ -n "${MASSIFYAI_LIAISON_DAEMON_RELAY:-}" ] && args+=(--relay "$MASSIFYAI_LIAISON_DAEMON_RELAY")
    child=""
    trap '[ -n "$child" ] && kill -TERM "$child" 2>/dev/null; wait "$child" 2>/dev/null; exit 0' TERM INT
    while true; do
      node "$HERE/liaison-daemon.mjs" "${args[@]}" &
      child=$!
      set +e; wait "$child"; code=$?; set -e
      echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) liaison: daemon exited $code; restarting in 30 s"
      sleep 30
    done
    ;;
  stop)
    if pid=$(ours); then
      kill -TERM "$pid"
      for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
      rm -f "$PIDFILE"
      echo "liaison: background listener stopped (pid $pid)"
    else
      echo "liaison: background listener not running (no live process in $PIDFILE)"
    fi
    ;;
  status)
    if [ "${2:-}" = --stale-after ]; then
      shift
      if ours >/dev/null; then running=yes; else running=no; fi
      exec node "$HERE/liaison-daemon.mjs" check --state "$MASSIFYAI_LIAISON_DAEMON_STATE" --config "$CONFIG" --running "$running" "$@"
    fi
    if pid=$(ours); then echo "liaison: background listener running (pid $pid)"; running=0; else echo "liaison: background listener not running"; running=1; fi
    node "$HERE/liaison-daemon.mjs" describe --state "$MASSIFYAI_LIAISON_DAEMON_STATE" --config "$CONFIG"
    echo "notify: $(notify_state) ($CONFIG)"
    hb="$MASSIFYAI_LIAISON_DAEMON_STATE/liaison-daemon.heartbeat"
    if [ -f "$hb" ]; then echo "heartbeat: $(( $(date +%s) - $(node -p "Math.floor(require('fs').statSync(process.argv[1]).mtimeMs / 1000)" "$hb") ))s ago"; else echo "heartbeat: none yet"; fi
    echo "last event: $(grep -E 'liaison: (wake|quiet|drop) ' "$LOG" 2>/dev/null | tail -n 1 || true)"
    echo "last error: $(grep -E 'liaison: ((wake|quiet) error|could not|handling failed|watcher exited|daemon exited|watcher stderr)' "$LOG" 2>/dev/null | tail -n 1 || true)"
    exit $running
    ;;
  log)
    tail -n 50 "$LOG"
    ;;
  *) echo "usage: liaison-daemon.sh start|stop|status [--stale-after DUR [--recheck-after DUR]]|log|notify [on|off]" >&2; exit 2 ;;
esac
