#!/usr/bin/env bash
# Stop only what scripts/demo_up.sh started (recorded in the state directory).
# Anything that was already running when demo_up ran is left alone.
# Never removes containers or volumes.
set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/demo_lib.sh"

STARTED="$STATE_DIR/started"
if [ ! -s "$STARTED" ]; then
  say "Nothing recorded in $STATE_DIR: demo_up started nothing (or it was already stopped)."
  exit 0
fi

stop_pid() { # stop_pid <name> <pid>
  local name="$1" pid="$2"
  if ! pid_alive "$pid"; then say "$name (pid $pid) already stopped"; return; fi
  say "Stopping $name (pid $pid)"
  kill "$pid" 2>/dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10; do pid_alive "$pid" || return 0; sleep 1; done
  warn "$name did not exit after 10 s; sending SIGKILL"
  kill -9 "$pid" 2>/dev/null
}

# macOS re-execs python/node, so the recorded pid may not own the socket. After a
# recorded process is stopped, also stop whatever still listens on ITS port.
stop_port() { # stop_port <name> <port>
  local pids; pids=$(lsof -nP -tiTCP:"$2" -sTCP:LISTEN 2>/dev/null || true)
  [ -n "$pids" ] || return 0
  say "Stopping $1 listener on :$2 (pid $pids)"
  kill $pids 2>/dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10; do lsof -nP -tiTCP:"$2" -sTCP:LISTEN >/dev/null 2>&1 || return 0; sleep 1; done
  kill -9 $pids 2>/dev/null
}

# Reverse order: caffeinate, web, api, ollama, then the container.
sort_lines() { awk '{a[NR]=$0} END{for(i=NR;i>=1;i--)print a[i]}' "$STARTED"; }
while read -r kind value; do
  case "$kind" in
    pid-caffeinate) stop_pid caffeinate "$value" ;;
    pid-web)        stop_pid "frontend preview" "$value"; stop_port "frontend preview" "$WEB_PORT" ;;
    pid-api)        stop_pid "API" "$value"; stop_port "API" "$API_PORT" ;;
    pid-ollama)     stop_pid "ollama serve" "$value" ;;
    container)      say "Stopping container $value (data volume untouched)"; docker stop "$value" >/dev/null ;;
  esac
done < <(sort_lines)

rm -f "$STARTED" "$STATE_DIR"/*.pid
say "Stopped. Logs remain in $STATE_DIR/"
