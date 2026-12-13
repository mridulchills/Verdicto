# Verdicto: multi-agent legal research for Indian Supreme Court judgments

A lawyer types a legal question and watches six agents run. Verdicto returns ranked
Supreme Court precedents with a score breakdown, a for-and-against debate, a
self-computed confidence and a trace. The language model runs locally (Ollama), so
no query text goes to a third-party LLM.

## Run the demo (one command)

Prerequisites on the Mac: Docker Desktop running, [Ollama](https://ollama.com) with
`ollama pull qwen2.5:7b-instruct`, Node 18+, Python 3.11+, and these two things that are
**not in git**:

- `data/index/cases.index`, `data/index/cases_mapping.json`, `data/eval/qpp_calibration.json`
  (copy or symlink the `data/` folder to the repo root);
- a Postgres container that already holds the corpus (7,096 cases). Default name
  `verdicto-eval-db`, port 5433.

```bash
scripts/demo_up.sh          # start everything, run a smoke query, print the URL
python3 scripts/demo_prerun.py   # optional: run the 3 demo queries so History has real runs (~25-75 s each)
scripts/demo_down.sh        # stop only what demo_up started
```

**After every `git pull`, run `scripts/demo_down.sh` before `scripts/demo_up.sh`.** `demo_up.sh`
leaves a healthy server alone, so a server started before the pull keeps serving the old
code. It now checks: the API reports its git commit in `GET /api/v1/health` (`version`), and
`demo_up.sh` prints a loud `STALE API` warning (twice) when that differs from the checkout.
It also rebuilds the frontend `dist/` whenever it is older than the source. If the embedding
model is in the local Hugging Face cache, `demo_up.sh` starts the API with `HF_HUB_OFFLINE=1`,
so the demo needs no internet on stage (it falls back to online mode when the model is not cached).
No `.env` file is needed: `demo_up.sh` sets the database, Ollama and index settings itself.

`demo_up.sh` is idempotent. It starts Ollama only if it is not answering, warms the
model, starts the existing Postgres container, starts the API (`uvicorn`, no reload)
and the production frontend (`vite preview`), waits for health, runs one fast smoke
query (debate off, about 5 s), and keeps the Mac awake with `caffeinate`. It never
creates a database: `docker compose up db` would create an empty one on the same
port, so do not use it for the demo. It stops with a clear error if Docker, the model,
the container or the index is missing.

The first run creates `Backend/.venv-demo` and installs `Backend/requirements.txt`
(several minutes: torch, faiss). Set `VERDICTO_VENV` to use another venv, and
`VERDICTO_EXTRA_SITE_PACKAGES` to reuse an existing site-packages instead of installing.

| Variable | Default |
|---|---|
| `API_PORT` / `WEB_PORT` | `8000` / `5173` |
| `DB_CONTAINER` / `DB_PORT` | `verdicto-eval-db` / `5433` |
| `DB_USER` / `DB_PASSWORD` / `DB_NAME` | `verdicto` / `verdicto_secret` / `verdicto` |
| `OLLAMA_MODEL` / `OLLAMA_HOST_URL` | `qwen2.5:7b-instruct` / `http://127.0.0.1:11434` |
| `SKIP_SMOKE` | `0` |

Process ids and logs go to `$TMPDIR/verdicto-demo-<API_PORT>/`. Tips: quit heavy apps
first (decode speed depends on free memory); a full analysis takes about 25-40 s.

### Sharing it (optional)

`scripts/demo_tunnel.sh` opens a Cloudflare quick tunnel to the frontend
(`brew install cloudflared`). **The app has no login**: anyone with the URL can start
jobs on your Mac. Keep the URL private and press Ctrl-C when finished. Query text
passes through Cloudflare while the tunnel is open.

## Architecture (as the code is)

```
Browser (React 19 + Vite, plain CSS)
   |  /api  (vite dev server / preview proxy; target VITE_API_PROXY_TARGET)
FastAPI  Backend/app       jobs run in-process as BackgroundTasks (a restart loses a running job)
   |-- Postgres 15   cases, citations, query_records (query history + traces)
   |-- FAISS         data/index/cases.index (all-MiniLM-L6-v2 embeddings, loaded at startup)
   '-- Ollama        qwen2.5:7b-instruct, local
```

Pipeline per query (`Backend/app/agents/`): **QueryPlanner** (LLM) → **Retriever**
(FAISS + Postgres `ts_rank`, merged with RRF) → **PrecedentWeighter** (citation, bench,
recency, domain, factual scores) → **Debate** (LLM: advocate, opposer and synthesis for
the top 3 cases) → **Evaluator** (label-free confidence from ranking signals) →
**Scheduler** (re-runs the weakest stage until confidence ≥ 0.85 or the pass limit; the
best pass is returned). Only the planner and the debate call the LLM.

API (`/api/v1`, docs at `/docs`): `POST /query`, `GET /query/{id}/status`,
`GET /query/{id}`, `GET /queries`, `GET /cases/{id}`, `GET /cases/{id}/similar`,
`GET /cases/{id}/citations`, `POST /cases/extract`, `GET /health`, `GET /stats`.
`POST /query` accepts `options.enable_debate=false` for a fast run.

## Feature status

Working: query submission, live per-agent progress, ranked precedents with score
components, debate, confidence and trace, History of stored runs, case detail and
citations from the corpus, system health and statistics from the live API.

Not built (do not present as working):

- Sign-up, login and per-user history. There is no auth code; history is global.
- A server-side report/export endpoint, and the `/analyze` + `/jobs` API from the
  Phase-2 report. Jobs are not durable. `app/worker.py` (Celery) is not used.
- The tuned BM25 + citation-propagation retriever. It lives only in the evaluation
  harness (`Backend/scripts/eval/`); the live service uses FAISS + `ts_rank`.
- Experiment Mode page is a static preview.

Confidence reaches 0.85 on only a minority of queries (28 % of 32 earlier runs); the
best pass is kept and labelled.

## Development

```bash
cp .env.example .env                       # optional; see the file for every key
cd Backend && python -m uvicorn app.main:app --port 8000     # no --reload during a demo
cd Frontend/webapp && npm install && npm run dev             # http://localhost:5173
cd Backend && pytest                                         # tests
```

Fresh database: `docker compose up db` then `cd Backend && alembic upgrade head`, then
ingest the corpus with `Backend/scripts/ingest/` (download, extract, segment, embed,
build FAISS index). The compose `api` and `worker` services are not needed for the demo.

## Tech stack

React 19, Vite 5, react-router; FastAPI, SQLAlchemy async, asyncpg; PostgreSQL 15;
FAISS (`all-MiniLM-L6-v2`); Ollama (`qwen2.5:7b-instruct`).
