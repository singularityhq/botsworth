"""CONTRACT: one omp transcript file -> parsed lines and the per-file facts the adapter needs.

Inlined from spikes/extract-omp/extract.py (gated B3 rules) and the account
table of spikes/adapter-omp/adapter.py.

GUARANTEES:
- `read_file(path)` returns every complete line's bytes (1-based by index + 1)
  and `(line_no, record)` pairs in file order; a trailing line without a
  newline is skipped and counted `n_partial`; an unparsable complete line is
  skipped and counted `n_malformed` (live files are appended while we read).
- `FileFacts` holds, per file: the first session header, title, first and last
  record timestamps (min/max) and the first in file order, every `toolCall` keyed by `toolCallId` with its
  `tool_execution_start` time and paired `toolResult` (paired by id only),
  async jobs matched to the launching call (`details.async.jobId`, task
  `progress[].id`), task child ids from `results[].id`/`progress[].id` with
  every task call that lists them, `unhandled`: the count of record types
  outside `HANDLED` and `IGNORED`, and `structural`: the anomaly counters for a
  tool result whose call is not in the file (`toolResult_without_call`) and an
  `async-result` job with no launching call (`async_result_unmatched`). A
  structural counter is not a record type; only `unhandled` feeds the ingest
  report's `unhandled_record_types`.
- The record-type set is closed (T1152 design A3): `HANDLED` is modelled,
  `IGNORED` names each type dropped on purpose with its reason and is neither
  modelled nor counted, and any other type is counted in `unhandled` (never
  fatal, never guessed).
- Tool timing: start = `tool_execution_start.data.startedAt`, end = the
  toolResult *record* timestamp (the message timestamp runs up to 0.8 s before
  startedAt; gated clock fix). No start record -> start = the issuing
  assistant's `completedAt`, `derived`. No result -> `missing`.
- `account(provider, credential, ts)` follows the table below; ChatGPT keys use
  Codex's plan-level format (`chatgpt-<plan_type>`, fallback `chatgpt-default`)
  so omp and Codex usage on one plan share one account key.

Account mapping evidence (spikes/adapter-omp/account_evidence.py, read-only over
~/.omp/agent/agent.db non-secret columns and Codex rollout `rate_limits`):
omp `usage_history` windows matched to Codex `rate_limits` by resets_at minute
and used_percent. Credential -> identity: openai-codex #2 -> a62ffd0b (740
rows), openai-codex #5 -> 529daac4 (558), openai-codex-2 #6 -> 529daac4 (558).
Codex plan for a62ffd0b: plus (263 + 777 + 49 + 12 + 8 matched windows, last
seen 2026-10-12). 529daac4: plus until its last 5 h/7 d window on
2026-10-01T12:11:10Z, then a `free` 30-day window (1 match). Unpinned
openai-codex calls: both identities were plus before that instant.
Not verified: that these identities are the same accounts as the Codex CLI's
auth; the mapping is plan-level only.

EXPECTS: an omp session JSONL (one `session` header per file, or a header
  repeated at record 1 with the same `id`).
FAILURE BEHAVIOR: a file without a session header -> ValueError; a second
  `session` record with a different `id` -> ValueError (the bundle's rejection
  reason names it, T1152 design A2).
DOES NOT: build ops, steps or events; read credentials.
"""

from __future__ import annotations

import json
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

HANDLED = frozenset({"session", "title", "message", "model_usage", "custom", "custom_message", "compaction"})

# Types the adapter reads and deliberately drops, with the reason. Handled and
# ignored types are a closed set; anything else is counted in `unhandled`.
IGNORED: dict[str, str] = {
    "model_change": "calls carry their own model fields; no effect on cost, tokens or turns",
    "thinking_level_change": "no effect on turns, context tokens or cost",
    "session_init": "subagent start marker: no usage or cost; its task text is not read",
    "title_change": "the session title comes from `title` records only",
    "credential_pin": "account label only; calls carry their own credentialId",
    "ttsr_injection": "injected text with no usage; the next record is a message",
    "reset_boundary": (
        "marks /clear: pre-reset messages stay in the file and their cost counts; per-call context comes "
        "from each message's own usage, so the record cannot change it"
    ),
    "branch_summary": (
        "summarises an abandoned branch: no usage and no turn boundary, and the walk has no branch filter, "
        "so every message in the file counts"
    ),
    "service_tier_change": "reported usage.cost is copied as is; no effect on cost",
    "mode_change": "no effect on turns, context tokens or cost",
}

# (provider, credentialId) -> plus-until epoch ms (None = no observed end); see CONTRACT.
PLUS_UNTIL_529 = 1790856670000  # 2026-10-01T12:11:10Z, last plus window of identity 529daac4
CHATGPT_IDENTITY: dict[tuple[str, int | None], int | None] = {
    ("openai-codex", 2): None,
    ("openai-codex", 5): PLUS_UNTIL_529,
    ("openai-codex-2", None): PLUS_UNTIL_529,  # credential row 6 = identity 529daac4
}
DEFAULT_CHATGPT = "chatgpt-default"  # same fallback key as the Codex adapter


def account(provider: str | None, credential: int | None = None, ts: int | None = None) -> str:
    if provider and provider.startswith("openai-codex"):
        key = (provider, credential)
        if key in CHATGPT_IDENTITY:
            until = CHATGPT_IDENTITY[key]
            plus = until is None or (ts is not None and ts <= until)
            return "chatgpt-plus" if plus else DEFAULT_CHATGPT
        if key == ("openai-codex", None) and ts is not None and ts <= PLUS_UNTIL_529:
            return "chatgpt-plus"
        return DEFAULT_CHATGPT
    return f"{provider or 'unknown'}:{credential if credential is not None else 'unknown'}"


def iso_ms(s: Any) -> int | None:
    if not isinstance(s, str) or not s:
        return None
    return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000)


def num(v: Any) -> int | float | None:
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def as_int(v: Any) -> int | None:
    n = num(v)
    return None if n is None else round(n)


@dataclass(slots=True)
class FileLines:
    lines: list[bytes]
    records: list[tuple[int, dict]]
    n_malformed: int = 0
    n_partial: int = 0


def read_file(path: Path) -> FileLines:
    lines: list[bytes] = []
    records: list[tuple[int, dict]] = []
    out = FileLines(lines, records)
    with path.open("rb") as f:
        for raw in f:
            if not raw.endswith(b"\n"):
                out.n_partial += 1
                continue
            lines.append(raw)
            if not raw.strip():
                continue
            try:
                r = json.loads(raw)
            except json.JSONDecodeError:
                out.n_malformed += 1
                continue
            if isinstance(r, dict):
                records.append((len(lines), r))
            else:
                out.n_malformed += 1
    return out


@dataclass(slots=True)
class ToolFacts:
    call_id: str
    name: str | None
    args: dict
    line: int  # the assistant record carrying the toolCall
    issued_ms: int | None
    start_ms: int | None = None
    end_ms: int | None = None
    result: dict | None = None
    result_line: int | None = None
    jobs: list[int | None] = field(default_factory=list)  # matched async job durations


@dataclass(slots=True)
class FileFacts:
    header: dict
    header_line: int
    title: str | None
    first_ms: int | None
    last_ms: int | None
    first_line_ms: int | None  # D23: the first timestamp in file order
    tools: dict[str, ToolFacts]
    task_children: dict[str, set[str]]  # child id (file stem) -> the task toolCallIds listing it
    unhandled: Counter  # record types outside HANDLED and IGNORED
    structural: Counter  # toolResult_without_call, async_result_unmatched


def parse(fl: FileLines, path: Path) -> FileFacts:
    header: dict | None = None
    header_line = 0
    title = None
    first = last = first_line = None
    tools: dict[str, ToolFacts] = {}
    starts: dict[str, int | None] = {}
    task_children: dict[str, set[str]] = {}
    job_tool: dict[str, str] = {}
    unhandled: Counter = Counter()
    structural: Counter = Counter()
    for ln, r in fl.records:
        t = r.get("type")
        ts = iso_ms(r.get("timestamp"))
        if ts is not None:
            first = ts if first is None else min(first, ts)
            first_line = ts if first_line is None else first_line
            last = ts if last is None else max(last, ts)
        if t == "session":
            if header is None:
                header, header_line = r, ln
            elif r.get("id") != header.get("id"):
                raise ValueError(
                    f"conflicting session header: {path}: {header.get('id')!r} then {r.get('id')!r}"
                )
        elif t == "title":
            title = r.get("title") or title
        elif t == "message":
            m = r.get("message") or {}  # FALLBACK-OK: extract-omp gated rules, message-less record
            if m.get("role") == "assistant":
                issued = as_int(m.get("completedAt")) or ts
                for c in m.get("content") or []:
                    if isinstance(c, dict) and c.get("type") == "toolCall" and isinstance(c.get("id"), str):
                        args = c.get("arguments") if isinstance(c.get("arguments"), dict) else {}
                        tools[c["id"]] = ToolFacts(c["id"], c.get("name"), args, ln, issued)
            elif m.get("role") == "toolResult":
                _result(m, ln, ts, tools, starts, task_children, job_tool, structural)
        elif t == "custom" and r.get("customType") == "tool_execution_start":
            d = r.get("data") or {}  # FALLBACK-OK: extract-omp gated rules
            starts[d.get("toolCallId")] = iso_ms(d.get("startedAt")) or ts
        elif t == "custom_message" and r.get("customType") == "async-result":
            for job in (r.get("details") or {}).get("jobs") or []:  # FALLBACK-OK: extract-omp
                tc = tools.get(job_tool.get(job.get("jobId"), ""))
                if tc is None:
                    structural["async_result_unmatched"] += 1
                else:
                    tc.jobs.append(as_int(job.get("durationMs")))
        elif t not in HANDLED and t not in IGNORED:
            unhandled[str(t)] += 1
    if header is None:
        raise ValueError(f"no session header: {path}")
    return FileFacts(
        header, header_line, title, first, last, first_line, tools, task_children, unhandled, structural
    )


def _result(m, ln, ts, tools, starts, task_children, job_tool, structural) -> None:
    cid = m.get("toolCallId")
    tc = tools.get(cid)
    if tc is None:
        structural["toolResult_without_call"] += 1
        return
    tc.start_ms = starts.pop(cid, None)
    tc.end_ms, tc.result, tc.result_line = ts, m, ln
    det = m.get("details") if isinstance(m.get("details"), dict) else {}
    if tc.name == "task":
        for key in ("results", "progress"):
            for e in det.get(key) or []:
                if isinstance(e, dict) and isinstance(e.get("id"), str):
                    task_children.setdefault(e["id"], set()).add(cid)
                    if key == "progress":
                        job_tool[e["id"]] = cid
    a = det.get("async")
    if isinstance(a, dict) and a.get("jobId"):
        job_tool[a["jobId"]] = cid


def tool_timing(tc: ToolFacts) -> tuple[int | None, int | None, str]:
    if tc.start_ms is not None and tc.end_ms is not None:
        return tc.start_ms, tc.end_ms, "present"
    if tc.end_ms is not None and tc.issued_ms is not None:
        return tc.issued_ms, tc.end_ms, "derived"
    return tc.issued_ms, None, "missing"


def result_details(tc: ToolFacts) -> dict:
    det = (tc.result or {}).get("details")
    return det if isinstance(det, dict) else {}


def exit_code(tc: ToolFacts) -> int | None:
    det = result_details(tc)
    code = det.get("exitCode")
    if code is None and isinstance(det.get("cells"), list):
        cells = [c for c in det["cells"] if isinstance(c, dict)]
        codes = [c["exitCode"] for c in cells if c.get("exitCode") is not None]
        code = max(codes, key=abs) if codes else None
    return as_int(code)


def is_async(tc: ToolFacts) -> bool:
    det = result_details(tc)
    if isinstance(det.get("async"), dict):
        return True
    return tc.name == "task" and det.get("results") == [] and bool(det.get("progress"))


def header_ms(path: Path) -> int | None:
    with path.open(encoding="utf-8", errors="replace") as fh:
        for line in fh:
            try:
                r = json.loads(line)
            except json.JSONDecodeError:
                continue
            if r.get("type") == "session":
                return iso_ms(r.get("timestamp"))
    return None
