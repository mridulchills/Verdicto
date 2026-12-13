#!/usr/bin/env bash
# Share the demo through a Cloudflare quick tunnel (no account needed).
#
#   scripts/demo_tunnel.sh        # runs in the foreground; Ctrl-C closes the tunnel
#
# WARNING: Verdicto has NO LOGIN. Anyone who has the printed URL can use the app and
# start LLM jobs on this Mac. Keep the URL private and stop the tunnel (Ctrl-C) when
# you are done. Query text and results pass through Cloudflare's edge while it is open.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/demo_lib.sh"

command -v cloudflared >/dev/null || die "cloudflared not found. Install it: brew install cloudflared"
curl -sf "http://127.0.0.1:$WEB_PORT/api/v1/stats" >/dev/null \
  || die "Nothing serving the demo on :$WEB_PORT. Run scripts/demo_up.sh first."

printf '\033[31m%s\033[0m\n' \
  "NO LOGIN: anyone with the tunnel URL can use this app. Keep the URL private. Press Ctrl-C to close the tunnel when finished."
exec cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$WEB_PORT"
