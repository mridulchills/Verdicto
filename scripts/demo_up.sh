#!/usr/bin/env bash
# One-command demo start. Safe to run again: anything already healthy is left alone.
#
#   scripts/demo_up.sh
#
# Starts (only what is not already running): Ollama + model warm-up, the Postgres
# container, the FastAPI backend, and the production frontend build behind `vite preview`.
# Then runs one fast smoke query and prints the URL. See README.md ("Run the demo").
#
# Settings (environment variables, defaults in scripts/demo_lib.sh):
#   API_PORT=8000  WEB_PORT=5173  DB_CONTAINER=verdicto-eval-db  DB_PORT=5433
#   OLLAMA_MODEL=qwen2.5:7b-instruct  OLLAMA_HOST_URL=http://127.0.0.1:11434
#   VERDICTO_VENV=<path to Python venv>  (default Backend/.venv-demo, created if missing)
#   VERDICTO_EXTRA_SITE_PACKAGES=<dir>   (reuse an existing site-packages, skips the big install)
#   SKIP_SMOKE=1  skips the smoke query.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/demo_lib.sh"

mkdir -p "$STATE_DIR"
STARTED="$STATE_DIR/started"   # lines: "<kind> <pid-or-name>"; read by demo_down.sh
touch "$STARTED"
record() { echo "$1 $2" >> "$STARTED"; }

wait_for() { # wait_for <seconds> <description> <command...>
  local limit="$1" what="$2"; shift 2
  local i=0
  until "$@" >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -ge "$limit" ] && return 1
    sleep 1
  done
}

json_get() { python3 -c 'import sys,json
d=json.load(sys.stdin)
for k in sys.argv[1].split("."):
    d=d[k]
print(d)' "$1"; }

# ── 1. Preflight ─────────────────────────────────────────────────────────
command -v docker >/dev/null || die "docker not found. Install and start Docker Desktop."
docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start Docker Desktop and run this again."
command -v ollama >/dev/null || die "ollama not found. Install it from https://ollama.com and run: ollama pull $OLLAMA_MODEL"
command -v node >/dev/null && command -v npm >/dev/null || die "node/npm not found (Node 18+ required)."
command -v python3 >/dev/null || die "python3 not found."

[ -e "$REPO_ROOT/data/index/cases.index" ] || die "data/index/cases.index missing under $REPO_ROOT. The FAISS index is not in git: copy the data/ folder (needs data/index/ and data/eval/qpp_calibration.json) or symlink it to the repo root."
[ -e "$REPO_ROOT/data/eval/qpp_calibration.json" ] || warn "data/eval/qpp_calibration.json missing: confidence scores will be uncalibrated."

if ! docker inspect "$DB_CONTAINER" >/dev/null 2>&1; then
  die "Docker container '$DB_CONTAINER' does not exist. This script never creates a database (an empty one would give an empty demo). Set DB_CONTAINER/DB_PORT to the container that holds the 7,096 cases, or restore the dump — see README 'Database'."
fi

# ── 2. Ollama ────────────────────────────────────────────────────────────
if curl -sf "$OLLAMA_HOST_URL/api/tags" >/dev/null 2>&1; then
  say "Ollama already answering at $OLLAMA_HOST_URL"
else
  say "Starting Ollama"
  OLLAMA_KEEP_ALIVE=-1 nohup ollama serve > "$STATE_DIR/ollama.log" 2>&1 &
  record pid-ollama $!
  wait_for 30 "ollama" curl -sf "$OLLAMA_HOST_URL/api/tags" || die "Ollama did not start. See $STATE_DIR/ollama.log"
fi
curl -sf "$OLLAMA_HOST_URL/api/tags" | grep -q "\"$OLLAMA_MODEL\"" \
  || die "Model $OLLAMA_MODEL is not pulled. Run: ollama pull $OLLAMA_MODEL"
say "Warming $OLLAMA_MODEL (keeps it in memory for 30 min)"
curl -sf -m 120 "$OLLAMA_HOST_URL/api/generate" \
  -d "{\"model\":\"$OLLAMA_MODEL\",\"prompt\":\"hi\",\"stream\":false,\"keep_alive\":\"30m\",\"options\":{\"num_predict\":2}}" >/dev/null \
  || die "Ollama could not load $OLLAMA_MODEL (out of memory? close heavy apps)."

# ── 3. Postgres (existing container only) ────────────────────────────────
db_running() { [ "$(docker inspect -f '{{.State.Running}}' "$DB_CONTAINER" 2>/dev/null)" = "true" ]; }
if db_running; then
  say "Postgres container $DB_CONTAINER already running"
else
  say "Starting Postgres container $DB_CONTAINER"
  docker start "$DB_CONTAINER" >/dev/null
  record container "$DB_CONTAINER"
fi
wait_for 40 "postgres" docker exec "$DB_CONTAINER" pg_isready -U "$DB_USER" || die "Postgres in $DB_CONTAINER is not ready."
CASES=$(docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "select count(*) from cases" 2>/dev/null | tr -d '[:space:]' || true)
[ -n "$CASES" ] && [ "$CASES" -gt 0 ] 2>/dev/null || die "Database '$DB_NAME' in $DB_CONTAINER has no cases (got '${CASES:-nothing}'). Wrong container or empty database."
PUBLISHED=$(docker port "$DB_CONTAINER" 5432/tcp 2>/dev/null | head -1 | sed 's/.*://' || true)
[ "$PUBLISHED" = "$DB_PORT" ] || die "Container $DB_CONTAINER publishes port '${PUBLISHED:-none}', not $DB_PORT. Set DB_PORT=${PUBLISHED:-<port>}."
say "Database ok: $CASES cases on port $DB_PORT"

# ── 4. Python environment ────────────────────────────────────────────────
VENV="${VERDICTO_VENV:-$REPO_ROOT/Backend/.venv-demo}"
if [ ! -x "$VENV/bin/python" ]; then
  say "Creating Python venv at $VENV"
  PY=$(command -v python3.12 || command -v python3.11 || command -v python3) || die "No python3 found."
  "$PY" -m venv "$VENV"
  if [ -n "${VERDICTO_EXTRA_SITE_PACKAGES:-}" ]; then
    SP=$("$VENV/bin/python" -c 'import sysconfig;print(sysconfig.get_paths()["purelib"])')
    echo "$VERDICTO_EXTRA_SITE_PACKAGES" > "$SP/zz_verdicto_extra.pth"
    "$VENV/bin/pip" install -q fastapi 'uvicorn[standard]' python-multipart redis
  else
    say "Installing Backend/requirements.txt (several minutes: torch, faiss)"
    "$VENV/bin/pip" install -q -r "$REPO_ROOT/Backend/requirements.txt"
  fi
fi
"$VENV/bin/python" -c 'import fastapi, uvicorn, sqlalchemy, asyncpg, faiss, sentence_transformers, redis' 2>/dev/null \
  || die "Python venv $VENV is missing packages. Run: $VENV/bin/pip install -r $REPO_ROOT/Backend/requirements.txt"

# ── 5. API ───────────────────────────────────────────────────────────────
# Environment variables override Backend's .env, so the DB port and Ollama URL below always win.
export DATABASE_URL="postgresql+asyncpg://$DB_USER:$DB_PASSWORD@localhost:$DB_PORT/$DB_NAME"
export OLLAMA_URL="$OLLAMA_HOST_URL"
export OLLAMA_MODEL
export FAISS_INDEX_PATH="${FAISS_INDEX_PATH:-$REPO_ROOT/data/index/cases.index}"
export FAISS_MAPPING_PATH="${FAISS_MAPPING_PATH:-$REPO_ROOT/data/index/cases_mapping.json}"
export PYTHONDONTWRITEBYTECODE=1
# No network on stage: when the embedding model is already in the local Hugging Face cache,
# stop sentence-transformers from calling the Hub at start-up. Falls back to online otherwise.
HF_CACHE="${HF_HUB_CACHE:-${HF_HOME:-$HOME/.cache/huggingface}/hub}"
if [ -d "$HF_CACHE/models--sentence-transformers--all-MiniLM-L6-v2/snapshots" ] \
   && [ -n "$(ls -A "$HF_CACHE/models--sentence-transformers--all-MiniLM-L6-v2/snapshots" 2>/dev/null)" ]; then
  export HF_HUB_OFFLINE=1
  say "Embedding model found in local cache: Hugging Face offline mode on"
else
  warn "Embedding model not in $HF_CACHE: API will download it (needs internet once)."
fi

CODE_VERSION=$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)
STALE=""
API_URL="http://127.0.0.1:$API_PORT"
if curl -sf "$API_URL/api/v1/health" >/dev/null 2>&1; then
  RUNNING_VERSION=$(curl -sf "$API_URL/api/v1/health" | json_get version 2>/dev/null || echo "none (older than this check)")
  if [ "$CODE_VERSION" != unknown ] && [ "$RUNNING_VERSION" != "$CODE_VERSION" ]; then
    STALE="the API on :$API_PORT runs commit $RUNNING_VERSION but this checkout is at $CODE_VERSION"
    warn "STALE API: $STALE."
    warn "It was started before your last git pull and is serving OLD code. Fix: run scripts/demo_down.sh, then scripts/demo_up.sh."
    warn "(If demo_down.sh says nothing is recorded, stop the process on :$API_PORT: lsof -nP -iTCP:$API_PORT -sTCP:LISTEN)"
  else
    say "API already answering on :$API_PORT at commit $RUNNING_VERSION (left as is)"
  fi
else
  lsof -nP -iTCP:"$API_PORT" -sTCP:LISTEN >/dev/null 2>&1 && die "Port $API_PORT is in use by something that is not the Verdicto API."
  say "Starting API on :$API_PORT (loads FAISS + embedding model, ~15 s)"
  ( cd "$REPO_ROOT/Backend" && exec nohup "$VENV/bin/python" -m uvicorn app.main:app --host 127.0.0.1 --port "$API_PORT" \
      > "$STATE_DIR/api.log" 2>&1 < /dev/null ) &
  echo $! > "$STATE_DIR/api.pid"
  record pid-api "$(cat "$STATE_DIR/api.pid")"
  wait_for 120 "api" curl -sf "$API_URL/api/v1/health" || die "API did not become healthy. See $STATE_DIR/api.log"
fi
HEALTH=$(curl -sf "$API_URL/api/v1/health")
echo "$HEALTH" | grep -q '"faiss":"loaded"' || die "API is up but FAISS index not loaded: $HEALTH. See $STATE_DIR/api.log"
echo "$HEALTH" | grep -q '"database":"connected"' || die "API cannot reach the database: $HEALTH"
echo "$HEALTH" | grep -q '"reachable": *false' && warn "API reports Ollama unreachable: $HEALTH"
echo "$HEALTH" | grep -q '"redis":"connected"' || warn "Redis not running; only /health reports it, the demo still works."

# ── 6. Frontend ──────────────────────────────────────────────────────────
WEB_URL="http://127.0.0.1:$WEB_PORT"
WEBAPP="$REPO_ROOT/Frontend/webapp"
# Rebuild when dist/ is missing or older than any source file (vite preview serves dist/ from
# disk, so a rebuild also refreshes an already-running preview).
need_build() {
  [ -f "$WEBAPP/dist/index.html" ] || return 0
  [ -n "$(find "$WEBAPP/src" "$WEBAPP/public" "$WEBAPP/index.html" "$WEBAPP/package.json" "$WEBAPP/vite.config.js" \
          -type f -newer "$WEBAPP/dist/index.html" 2>/dev/null | head -1)" ]
}
build_frontend() {
  [ -d "$WEBAPP/node_modules" ] || { say "npm ci"; ( cd "$WEBAPP" && npm ci --no-audit --no-fund --loglevel=error ); }
  say "Building frontend"
  ( cd "$WEBAPP" && npm run build >"$STATE_DIR/web-build.log" 2>&1 ) || die "Frontend build failed. See $STATE_DIR/web-build.log"
}
if curl -sf "$WEB_URL/" >/dev/null 2>&1; then
  if need_build; then
    say "Frontend dist/ is older than the source: rebuilding (running preview serves the new build)"
    build_frontend
  else
    say "Frontend already answering on :$WEB_PORT, dist/ is up to date (left as is)"
  fi
else
  lsof -nP -iTCP:"$WEB_PORT" -sTCP:LISTEN >/dev/null 2>&1 && die "Port $WEB_PORT is in use by something else."
  if need_build; then build_frontend; else say "Frontend dist/ is up to date (build skipped)"; fi
  say "Starting frontend on :$WEB_PORT"
  ( cd "$WEBAPP" && VITE_API_PROXY_TARGET="$API_URL" exec nohup ./node_modules/.bin/vite preview --host 127.0.0.1 --port "$WEB_PORT" --strictPort \
      > "$STATE_DIR/web.log" 2>&1 < /dev/null ) &
  echo $! > "$STATE_DIR/web.pid"
  record pid-web "$(cat "$STATE_DIR/web.pid")"
  wait_for 30 "web" curl -sf "$WEB_URL/" || die "Frontend did not start. See $STATE_DIR/web.log"
fi
curl -sf "$WEB_URL/api/v1/stats" >/dev/null || die "Frontend on :$WEB_PORT does not reach the API (proxy points elsewhere?). If a stale preview is running, stop it and re-run."

# ── 7. Keep the Mac awake while the stack we started runs ────────────────
if grep -q '^pid-api ' "$STARTED" 2>/dev/null && command -v caffeinate >/dev/null && ! grep -q '^pid-caffeinate ' "$STARTED"; then
  caffeinate -dimsu -w "$(cat "$STATE_DIR/api.pid")" >/dev/null 2>&1 < /dev/null &
  record pid-caffeinate $!
fi

# ── 8. Smoke query (debate off: ~5 s, exercises planner, retriever, weighter, scheduler) ─
if [ "${SKIP_SMOKE:-0}" != "1" ]; then
  say "Smoke query"
  QID=$(curl -sf -X POST "$API_URL/api/v1/query" -H 'content-type: application/json' \
    -d '{"query":"Can a non-signatory company be bound by an arbitration agreement because it belongs to the same corporate group?","options":{"enable_debate":false}}' \
    | json_get query_id) || die "Smoke query was rejected by the API."
  STATUS=processing; i=0
  while [ "$STATUS" = processing ] && [ "$i" -lt 120 ]; do
    sleep 2; i=$((i + 1))
    STATUS=$(curl -sf "$API_URL/api/v1/query/$QID/status" | json_get status) || STATUS=processing
  done
  [ "$STATUS" = complete ] || die "Smoke query ended as '$STATUS' (see $STATE_DIR/api.log). Is Ollama responding?"
  curl -sf "$API_URL/api/v1/query/$QID" | python3 -c 'import sys,json
d=json.load(sys.stdin); r=d["results"]
assert r, "no results"
print("   smoke ok: %d ms, top result: %s" % (d["processing_time_ms"], r[0]["title"]))' \
    || die "Smoke query returned no results."
fi

echo
if [ -n "$STALE" ]; then
  warn "REMINDER: STALE API ($STALE). Run scripts/demo_down.sh, then scripts/demo_up.sh, before the demo."
fi
say "Verdicto demo is up:  $WEB_URL"
echo "   API docs: $API_URL/docs    logs: $STATE_DIR/"
echo "   Optional: scripts/demo_prerun.py (recorded runs for History)   Stop: scripts/demo_down.sh"
