#!/usr/bin/env python3
"""Run the three demo queries through the live API so they appear in History.

Each query is a normal, full pipeline run (planner, retriever, weighter, debate,
evaluator, scheduler) stored by the app itself. Nothing is seeded or edited.
Standard library only. Takes about 25-75 s per query, one at a time.

    python3 scripts/demo_prerun.py                 # all three, API on :8000
    python3 scripts/demo_prerun.py --api http://127.0.0.1:8199
    python3 scripts/demo_prerun.py --only 2        # just Q2
    python3 scripts/demo_prerun.py --no-debate     # fast runs (~5 s), no debate panel
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request

QUERIES = [
    "Can a company that never signed the arbitration agreement be joined to the arbitration "
    "because it belongs to the same corporate group as the signatory?",
    "In a conviction based purely on circumstantial evidence, how complete must the chain of "
    "circumstances be, and can the court convict if the chain has a gap?",
    "Was the Central Government's decision to demonetise high-value currency notes valid, and "
    "was the procedure under the RBI Act followed?",
]


def call(base: str, path: str, body: dict | None = None, timeout: int = 30):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        base + path, data=data, headers={"content-type": "application/json"} if data else {}
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.load(resp)


def run_one(base: str, text: str, debate: bool, timeout_s: int) -> dict:
    qid = call(base, "/api/v1/query", {"query": text, "options": {"enable_debate": debate}})["query_id"]
    start = time.monotonic()
    while True:
        if time.monotonic() - start > timeout_s:
            raise TimeoutError(f"still processing after {timeout_s}s (query_id {qid})")
        time.sleep(2)
        status = call(base, f"/api/v1/query/{qid}/status")["status"]
        if status == "complete":
            return call(base, f"/api/v1/query/{qid}") | {"query_id": qid}
        if status == "failed":
            raise RuntimeError(f"pipeline failed (query_id {qid}); see the API log")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--api", default="http://127.0.0.1:8000", help="API base URL (default %(default)s)")
    ap.add_argument("--only", type=int, choices=[1, 2, 3], help="run just one of the three queries")
    ap.add_argument("--no-debate", action="store_true", help="skip the debate stage (fast)")
    ap.add_argument("--timeout", type=int, default=300, help="per-query timeout in seconds")
    args = ap.parse_args()
    base = args.api.rstrip("/")

    try:
        health = call(base, "/api/v1/health")
    except (urllib.error.URLError, OSError) as exc:
        print(f"error: API not reachable at {base} ({exc}). Run scripts/demo_up.sh first.", file=sys.stderr)
        return 2
    if health.get("database") != "connected" or health.get("faiss") != "loaded":
        print(f"error: API unhealthy: {health}", file=sys.stderr)
        return 2

    picked = [(i, q) for i, q in enumerate(QUERIES, 1) if args.only in (None, i)]
    failures = 0
    for i, text in picked:
        print(f"Q{i}: {text[:70]}...", flush=True)
        try:
            result = run_one(base, text, not args.no_debate, args.timeout)
        except (TimeoutError, RuntimeError, urllib.error.URLError, OSError) as exc:
            failures += 1
            print(f"    FAILED: {exc}")
            continue
        rows = result.get("results") or []
        top = rows[0].get("title", "?") if rows else "(no results)"
        secs = (result.get("processing_time_ms") or 0) / 1000
        print(f"    done in {secs:.1f} s, {len(rows)} results, top: {top}")
        print(f"    query_id {result['query_id']}")
    print("Done. The runs are now in History." if not failures else f"{failures} of {len(picked)} failed.")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
