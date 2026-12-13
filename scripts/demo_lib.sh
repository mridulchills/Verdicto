# Shared settings for demo_up.sh / demo_down.sh / demo_tunnel.sh. Sourced, not executed.
# Every value can be overridden from the environment.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"

API_PORT="${API_PORT:-8000}"
WEB_PORT="${WEB_PORT:-5173}"
DB_CONTAINER="${DB_CONTAINER:-verdicto-eval-db}"
DB_PORT="${DB_PORT:-5433}"
DB_USER="${DB_USER:-verdicto}"
DB_PASSWORD="${DB_PASSWORD:-verdicto_secret}"
DB_NAME="${DB_NAME:-verdicto}"
OLLAMA_HOST_URL="${OLLAMA_HOST_URL:-http://127.0.0.1:11434}"
OLLAMA_MODEL="${OLLAMA_MODEL:-qwen2.5:7b-instruct}"

# Process ids and logs live outside the repository, one directory per API port,
# so two demo stacks on different ports never see each other's state.
STATE_DIR="${VERDICTO_DEMO_STATE:-${TMPDIR:-/tmp}/verdicto-demo-${API_PORT}}"
STATE_DIR="${STATE_DIR%/}"

say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

pid_alive() { [ -n "${1:-}" ] && kill -0 "$1" 2>/dev/null; }
