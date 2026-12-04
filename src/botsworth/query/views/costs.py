"""CONTRACT: the T1161 cost-kind, tool-carry and compaction estimates (owner Q2b/Q2c;
interfaces.md §3.3 `Kinds`, API-20 `agents`, API-21/API-22 `CompactionRow`, API-22 `carry`,
API-24 `cost_kinds`).

GUARANTEES:
- `kinds_of_row` / `kinds_sql` / `kinds_from_sums` / `cost_kinds` / `_row_kinds`: reread = cache
  read, new = cache write + uncached input, wrote = output; over priced calls the three USD values
  sum to the rows' `cost_usd` (1e-9). Priced means the row carries at least one cost part
  (`_has_cost_parts`, QRY-43); a reported-only total (omp) is unpriced, so every kind USD is null.
- `Costs.carry`: the proven method (the v3 levels.py F-loop, as v4 proto data.py
  `main_tool_rows` states it) over the schema-14 sizes. An estimate, never part of any sum.
  None when the call has no successor, when the tool's `input_chars` is NULL (Codex/omp store
  no sizes), or when the tool sits under no call of its thread.
- `Costs.compactions`: every stored `compaction` event of the session, ts order. `way` is
  `summary` only when an `isCompactSummary` record follows the boundary in the raw log (read
  through the pointer's provider root, design §4.9); `cost_est_usd` is the low estimate
  `pre_tokens × cache-read rate + summary chars × 0.323 × output rate` at the call-before's
  own rates, 0.0 for `note`, None when unpriceable. Never part of any sum.
- `agent_totals`: the main thread, then each subagent engagement in start order; the
  `cost_usd` values sum to the session total.
EXPECTS: schema 14 (the size columns, `thread_rowid`/`thread_pos` per DM-92, the per-call cost
parts). A rate is each call's own `cost_part / tokens`.
FAILURE BEHAVIOR: a pointer that does not parse raises `pointer.PointerError`; a compaction whose
source file is gone keeps `way = "note"` and `cost_est_usd = None` (design §9 `source_missing`);
a call whose owned row is not in its thread raises AssertionError.
DOES NOT: write anything, or read a provider file for anything but the compaction summary
window (the `pointer` path mapping).
"""

from __future__ import annotations

import bisect
import json
import sqlite3
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from botsworth import pointer
from botsworth.query import wire
from botsworth.sourcefile import open_source

# The compaction summary's tokens-per-char (the proven method's constant; an estimate, never
# in a sum).
SUMMARY_TOK_PER_CHAR = 0.323
# How many records after a compact boundary may hold the isCompactSummary record (data.py :287).
_SUMMARY_WINDOW = 5


# ── the three kinds of any set of llm_calls ───────────────────────────────────


def _val(tok: int | None, usd: float | None, priced: int) -> wire.KindVal:
    # FALLBACK-OK: interfaces.md §3.3 (T1161) — an aggregate with no priced call has no kind USD
    return wire.KindVal(tok, usd if priced else None)


def _has_cost_parts(row: Mapping[str, Any]) -> bool:
    """The row carries at least one computed cost part (QRY-43: a reported-only total carries none)."""
    return any(
        row[c] is not None
        for c in ("cost_in_usd", "cost_cache_read_usd", "cost_out_usd", "cost_cache_write_usd")
    )


def _new_tok(row: Mapping[str, Any]) -> int | None:
    """QRY-43 `new` tokens: uncached input + cache write; null when the call records neither."""
    if row["in_tok"] is None and row["cache_write_tok"] is None:
        return None
    # FALLBACK-OK: interfaces.md QRY-43 — a call with one of the two parts contributes 0 for the missing one
    return (row["in_tok"] or 0) + (row["cache_write_tok"] or 0)


def _new_usd(row: Mapping[str, Any], priced: bool) -> float | None:
    """QRY-43 `new` USD: input + cache write when the row is priced, else null. One rule for every caller."""
    # FALLBACK-OK: interfaces.md QRY-43 — a call without one of the part prices contributes 0 for it
    return (row["cost_in_usd"] or 0) + (row["cost_cache_write_usd"] or 0) if priced else None


def kinds_of_row(row: Mapping[str, Any]) -> wire.Kinds:
    """The three cost kinds of one `ops` row (its own cost-part and token columns). The kind USD
    is null when the row carries no cost parts (a reported-only total, QRY-43)."""
    # NULL cost parts and tokens are 0 in the kind sums (the pattern every `x or 0` in this
    # module follows) — FALLBACK-OK: interfaces.md QRY-43/QRY-11 — a call without a part or a
    # price contributes 0 to that kind's USD and tokens; none at all leaves the kind USD null
    priced = _has_cost_parts(row)
    return wire.Kinds(
        _val(row["cache_read_tok"], row["cost_cache_read_usd"], 1 if priced else 0),
        _val(_new_tok(row), _new_usd(row, priced), 1 if priced else 0),
        _val(row["out_tok"], row["cost_out_usd"], 1 if priced else 0),
    )


_KIND_SQL = """
SELECT total(cache_read_tok) AS reread_tok, total(cost_cache_read_usd) AS reread_usd,
       total(in_tok) + total(cache_write_tok) AS new_tok,
       total(cost_in_usd) + total(cost_cache_write_usd) AS new_usd,
       total(out_tok) AS wrote_tok, total(cost_out_usd) AS wrote_usd,
       sum(CASE WHEN cost_in_usd IS NOT NULL OR cost_cache_read_usd IS NOT NULL
                     OR cost_out_usd IS NOT NULL OR cost_cache_write_usd IS NOT NULL
                THEN 1 ELSE 0 END) AS priced
"""


def kinds_sql(conn: sqlite3.Connection, where: str, args: Sequence[Any]) -> wire.Kinds:
    """The kinds of the llm_calls `where` names (a turn, agent thread or whole session)."""
    r = conn.execute(
        f"{_KIND_SQL} FROM ops WHERE kind = 'llm_call' AND duplicate_of IS NULL AND {where}", args
    ).fetchone()
    return kinds_from_sums(
        r["reread_tok"],
        r["reread_usd"],
        r["new_tok"],
        r["new_usd"],
        r["wrote_tok"],
        r["wrote_usd"],
        r["priced"],
    )


def kinds_from_sums(
    reread_tok: int,
    reread_usd: float,
    new_tok: int,
    new_usd: float,
    wrote_tok: int,
    wrote_usd: float,
    priced: int,
) -> wire.Kinds:
    """`kinds_of_row` summed over rows already accumulated (the scan of a turn, `rows.Agg`)."""
    return wire.Kinds(
        _val(int(reread_tok), reread_usd, priced),
        _val(int(new_tok), new_usd, priced),
        _val(int(wrote_tok), wrote_usd, priced),
    )


# ── one thread's calls ───────────────────────────────────────────────────────


@dataclass(slots=True)
class ThreadCall:
    """One llm_call of a thread with the facts the estimates use. `*_rate` is USD per token."""

    pos: int
    rowid: int
    op_id: str
    start_ms: int | None
    out_tok: int | None
    reasoning_tok: int | None
    out_text_chars: int | None
    out_tool_chars: int | None
    new_chars: int | None
    in_tok: int | None
    cache_read_tok: int | None
    cache_write_tok: int | None
    cost_in_usd: float | None
    cost_out_usd: float | None
    cost_cache_read_usd: float | None
    cost_cache_write_usd: float | None
    out_ratio: float = 0.0
    write_ratio: float = 0.0
    out_rate: float = 0.0
    write_rate: float = 0.0
    cr_rate: float = 0.0


def _rate(usd: float | None, tok: int | None) -> float:
    # FALLBACK-OK: interfaces.md API-22 (T1161) carry — a call with no own price for a part has
    # no rate for it; that part of the estimate bills 0
    return usd / tok if usd is not None and tok else 0.0


def _ratio(numerator: float, denominator: float | None) -> float:
    # FALLBACK-OK: interfaces.md API-22 (T1161) carry — no stored chars means no char share
    return numerator / denominator if denominator else 0.0


def thread_calls(conn: sqlite3.Connection, thread_rowid: int) -> list[ThreadCall]:
    """The thread's llm_calls in `thread_pos` order, with ratios and rates."""
    rows = conn.execute(
        """
        SELECT rowid, op_id, start_ms, thread_pos, out_tok, reasoning_tok,
               out_text_chars, out_tool_chars, new_chars, in_tok, cache_read_tok, cache_write_tok,
               cost_in_usd, cost_out_usd, cost_cache_read_usd, cost_cache_write_usd
        FROM ops WHERE thread_rowid = ? AND kind = 'llm_call' AND duplicate_of IS NULL
        ORDER BY thread_pos, pre
        """,
        (thread_rowid,),
    ).fetchall()
    out: list[ThreadCall] = []
    prev_out = 0
    for i, r in enumerate(rows, 1):
        # `thread_pos` counts dropped duplicates too, so positions may skip; the owned rank (i) is
        # the position the estimates use (see `Costs._rank`)
        nonthink = (r["out_tok"] or 0) - (r["reasoning_tok"] or 0)
        chars = (r["out_text_chars"] or 0) + (r["out_tool_chars"] or 0)
        call = ThreadCall(
            pos=i,
            rowid=r["rowid"],
            op_id=r["op_id"],
            start_ms=r["start_ms"],
            out_tok=r["out_tok"],
            reasoning_tok=r["reasoning_tok"],
            out_text_chars=r["out_text_chars"],
            out_tool_chars=r["out_tool_chars"],
            new_chars=r["new_chars"],
            in_tok=r["in_tok"],
            cache_read_tok=r["cache_read_tok"],
            cache_write_tok=r["cache_write_tok"],
            cost_in_usd=r["cost_in_usd"],
            cost_out_usd=r["cost_out_usd"],
            cost_cache_read_usd=r["cost_cache_read_usd"],
            cost_cache_write_usd=r["cost_cache_write_usd"],
        )
        call.out_ratio = _ratio(nonthink, chars)
        # FALLBACK-OK: interfaces.md QRY-43a — a call that writes less cache than the previous
        # call's output added no net new context; a negative ratio would show negative tokens
        call.write_ratio = _ratio(max(0, (r["cache_write_tok"] or 0) - prev_out), r["new_chars"])
        call.out_rate = _rate(r["cost_out_usd"], r["out_tok"])
        call.write_rate = _rate(r["cost_cache_write_usd"], r["cache_write_tok"])
        call.cr_rate = _rate(r["cost_cache_read_usd"], r["cache_read_tok"])
        out.append(call)
        prev_out = r["out_tok"] or 0
    return out


def main_thread_rowid(conn: sqlite3.Connection, root: int) -> int:
    """`thread_rowid` of the session's main thread: the session op's own rowid (DM-92 walk)."""
    return conn.execute("SELECT op_rowid FROM sessions WHERE rowid = ?", (root,)).fetchone()[0]


# ── compactions ──────────────────────────────────────────────────────────────


def _content_chars(content: Any) -> int:
    """Chars of one record content, the measure `adapters/claude/sizes.content_chars` stored the
    sizes with (ported, so the query layer does not import an adapter)."""
    if isinstance(content, str):
        return len(content)
    if isinstance(content, dict):
        if "text" in content:
            return len(content.get("text") or "")  # FALLBACK-OK: calls.py _result_bytes
        return len(json.dumps(content, ensure_ascii=False))
    total = 0
    # FALLBACK-OK: adapters/claude/sizes.py content_chars — the measure this port follows: a
    # non-list content is measured in its own form, an empty one is 0
    for b in content or []:
        if isinstance(b, str):
            total += len(b)
        elif isinstance(b, dict):
            if b.get("type") == "text":
                total += len(b.get("text") or "")  # FALLBACK-OK: calls.py _result_bytes
            elif b.get("type") == "tool_result":
                total += _content_chars(b.get("content"))
            elif b.get("type") == "thinking":
                total += len(b.get("thinking") or "")  # FALLBACK-OK: calls.py _result_bytes
            else:
                total += len(json.dumps(b, ensure_ascii=False))
    return total


def _summary_chars(src: str, roots: dict[str, Path] | None) -> int | None:
    """Chars of the `isCompactSummary` record within the window after the boundary `src` points
    at; None when there is none, or the raw log is gone."""
    p = pointer.parse(src)
    assert isinstance(p.locator, pointer.Lines), f"compaction pointer is not a line locator: {src}"
    resolved = pointer.DEFAULT_ROOTS if roots is None else roots
    if p.provider not in resolved:
        raise pointer.PointerError(f"no root for provider {p.provider!r}")
    file = Path(resolved[p.provider]) / p.relpath
    if not file.is_file():
        # FALLBACK-OK: design §9 — the raw log can be gone (source_missing); nothing to price
        return None
    chars = None
    with open_source(file) as fh:
        for i, raw in enumerate(fh, 1):
            if i <= p.locator.first:
                continue
            if i > p.locator.first + _SUMMARY_WINDOW:
                break
            try:
                rec = json.loads(raw)
            except json.JSONDecodeError:
                # FALLBACK-OK: adapters/__init__.py _iter_lines — a malformed line is skipped
                # at ingest (no usable JSON), so the summary window skips it too
                continue
            if rec.get("isCompactSummary"):
                chars = _content_chars((rec.get("message") or {}).get("content"))
                break
    return chars


@dataclass(slots=True)
class Compaction:
    """One stored compaction with its place in the main thread (1-based call positions)."""

    row: wire.CompactionRow
    turn_op_id: str | None
    ts_ms: int | None
    call_before: int | None
    call_after: int | None
    call_after_rowid: int | None


def _compactions(conn: sqlite3.Connection, root: int, roots: dict[str, Path] | None) -> list[Compaction]:
    main = thread_calls(conn, main_thread_rowid(conn, root))
    starts = [c.start_ms for c in main]
    out: list[Compaction] = []
    for ev in conn.execute(
        "SELECT event_id, op_id, ts_ms, fields, src FROM events_v WHERE root_rowid = ? "
        "AND kind = 'compaction' ORDER BY ts_ms, event_id",
        (root,),
    ):
        f = json.loads(ev["fields"])
        before = after = None
        if ev["ts_ms"] is not None:
            k = bisect.bisect_right(starts, ev["ts_ms"])
            if k:
                before = main[k - 1].pos
            if k < len(main):
                after = main[k].pos
        chars = _summary_chars(ev["src"], roots)
        way = "summary" if chars is not None else "note"
        cost_est: float | None
        if way == "note":
            cost_est = 0.0
        elif before is not None and f.get("pre_tokens") is not None:
            cb = main[before - 1]
            cost_est = f["pre_tokens"] * cb.cr_rate + chars * SUMMARY_TOK_PER_CHAR * cb.out_rate
        else:
            # FALLBACK-OK: interfaces.md API-22 (T1161) — a summary before any call has no rate
            cost_est = None
        out.append(
            Compaction(
                row=wire.CompactionRow(
                    id=ev["event_id"],
                    # FALLBACK-OK: adapters/claude/events.py (design §4.11) — a trigger outside
                    # manual/auto is stored as "unknown"
                    trigger=f.get("trigger") or "unknown",
                    pre_tokens=f.get("pre_tokens"),
                    post_tokens=f.get("post_tokens"),
                    duration_ms=f.get("duration_ms"),
                    ts_ms=ev["ts_ms"],
                    way=way,
                    cost_est_usd=cost_est,
                    read_before=main[before - 1].cache_read_tok if before else None,
                    read_after=main[after - 1].cache_read_tok if after else None,
                    write_after=main[after - 1].cache_write_tok if after else None,
                ),
                turn_op_id=ev["op_id"],
                ts_ms=ev["ts_ms"],
                call_before=before,
                call_after=after,
                call_after_rowid=main[after - 1].rowid if after else None,
            )
        )
    return out


# ── the per-session estimate holder ───────────────────────────────────────────


class Costs:
    """The per-session estimate state one view pass needs: threads, compactions, carries.

    Threads load lazily, once per thread; compactions load once. `roots` are the pointer roots
    for the compaction summaries (None: `pointer.DEFAULT_ROOTS`)."""

    def __init__(self, conn: sqlite3.Connection, root: int, roots: dict[str, Path] | None = None) -> None:
        self.conn, self.root, self.roots = conn, root, roots
        self._threads: dict[int, list[ThreadCall]] = {}
        self._compactions: list[Compaction] | None = None

    def thread(self, thread_rowid: int) -> list[ThreadCall]:
        if thread_rowid not in self._threads:
            self._threads[thread_rowid] = thread_calls(self.conn, thread_rowid)
        return self._threads[thread_rowid]

    def _rank(self, thread_rowid: int) -> dict[int, int]:
        """`{call rowid: 0-based owned position}` of a thread. Owned calls only: `thread_pos`
        counts duplicates too (a dropped copy leaves a hole, as the qstore fixtures show)."""
        return {c.rowid: i for i, c in enumerate(self.thread(thread_rowid))}

    def compactions(self) -> list[Compaction]:
        if self._compactions is None:
            self._compactions = _compactions(self.conn, self.root, self.roots)
        return self._compactions

    def after_compaction(self, call_rowid: int) -> bool:
        return any(c.call_after_rowid == call_rowid for c in self.compactions())

    def carry(self, tool: Mapping[str, Any]) -> wire.Carry | None:
        """The carry estimate of one tool_call `ops` row (`thread_rowid`, `parent_rowid`,
        `input_chars`, `result_chars`). Call numbers are the owned positions in the thread.
        None when the call has no successor or the sizes are absent."""
        if tool["input_chars"] is None:
            return None
        calls = self.thread(tool["thread_rowid"])
        i = self._rank(tool["thread_rowid"]).get(tool["parent_rowid"])
        if i is None or i + 1 >= len(calls):
            # under no owned call of the thread (a dropped duplicate), or the call has no successor
            return None
        cur, nxt = calls[i], calls[i + 1]
        request_tok = tool["input_chars"] * cur.out_ratio
        # FALLBACK-OK: data-model.md §2.2 (T1161) result_chars — NULL is "no result recorded"
        result_tok = (tool["result_chars"] or 0) * nxt.write_ratio
        n = i + 1
        first = n + 2
        last = self._last_read(tool["thread_rowid"], n)
        reads = max(0, last - first + 1)
        request_usd = request_tok * (cur.out_rate + nxt.write_rate)
        result_usd = result_tok * nxt.write_rate
        reread_usd = (request_tok + result_tok) * self._reread_rate(tool["thread_rowid"], first, last)
        return wire.Carry(
            request_tok=request_tok,
            request_usd=request_usd,
            result_tok=result_tok,
            result_usd=result_usd,
            reads=reads,
            read_first_call=first if reads else None,
            read_last_call=last if reads else None,
            reread_usd=reread_usd,
            total_usd=request_usd + result_usd + reread_usd,
        )

    def _reread_rate(self, thread_rowid: int, first: int, last: int) -> float:
        """Sum of the cache-read rates of the calls that re-read (`first`..`last`, 1-based):
        each re-read is paid by the reading call, at that call's own rate (QRY-43a)."""
        calls = self.thread(thread_rowid)
        return sum(
            calls[k].cr_rate or _nearest_cr_rate(calls, k) for k in range(first - 1, min(last, len(calls)))
        )

    def _last_read(self, thread_rowid: int, n: int) -> int:
        """The last call that re-reads a tool of call n: the call before the next compaction
        (main thread; data.py `last_read_for`), else the thread's last call."""
        if thread_rowid == main_thread_rowid(self.conn, self.root):
            for c in self.compactions():
                if c.call_before is not None and c.call_before >= n:
                    return c.call_before
        return len(self.thread(thread_rowid))

    def cost_kinds(self, o: Mapping[str, Any]) -> wire.CostKinds:
        """`CallDetail.cost_kinds` of an llm_call `ops` row: each kind's named parts, USD summing
        exactly to the kind (a trailing remainder item absorbs the estimate error)."""
        calls = self.thread(o["thread_rowid"])
        i = self._rank(o["thread_rowid"]).get(o["rowid"])
        if i is None:
            # FALLBACK-OK: design §4.4 — a duplicate serves its owner's pointer; it holds no
            # thread position and no usage of its own, so its kinds are its stored parts only
            return _row_kinds(o)
        cur = calls[i]

        priced = _has_cost_parts(o)  # QRY-43: a reported-only total (omp) has no parts, so it is unpriced

        wrote_tok = o["out_tok"]
        wrote_usd = o["cost_out_usd"] if priced else None
        wrote: list[wire.CostKindItem] = []
        reasoning = o["reasoning_tok"] or 0
        if reasoning:
            wrote.append(wire.CostKindItem("thinking", reasoning, reasoning * cur.out_rate, False))
        if o["out_text_chars"]:
            tok = o["out_text_chars"] * cur.out_ratio
            wrote.append(wire.CostKindItem("text", tok, tok * cur.out_rate, True))
        for t in self._tools_of(o["rowid"]):
            if t["input_chars"] is not None:
                tok = t["input_chars"] * cur.out_ratio
                wrote.append(wire.CostKindItem("tool_request", tok, tok * cur.out_rate, True, t["op_id"]))

        new_tok = _new_tok(o)
        new_usd = _new_usd(o, priced)
        new: list[wire.CostKindItem] = []
        if o["in_tok"]:
            new.append(wire.CostKindItem("input", o["in_tok"], o["cost_in_usd"] or 0.0, False))
        if i > 0:
            prev = calls[i - 1]
            for t in self._tools_of(prev.rowid):
                if t["result_chars"] is not None:
                    tok = t["result_chars"] * cur.write_ratio
                    new.append(wire.CostKindItem("tool_result", tok, tok * cur.write_rate, True, t["op_id"]))

        reread_tok = o["cache_read_tok"]
        reread_usd = o["cost_cache_read_usd"] if priced else None
        reread_items = (
            [wire.CostKindItem("reread", reread_tok, reread_usd or 0.0, False)] if reread_tok else []
        )
        return wire.CostKinds(
            _kind(reread_tok, reread_usd, reread_items),
            _kind(new_tok, new_usd, new),
            _kind(wrote_tok, wrote_usd, wrote),
        )

    def _tools_of(self, call_rowid: int) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT rowid, op_id, input_chars, result_chars FROM ops "
            "WHERE parent_rowid = ? AND kind = 'tool_call' AND duplicate_of IS NULL ORDER BY pre",
            (call_rowid,),
        ).fetchall()


def _nearest_cr_rate(calls: Sequence[ThreadCall], k: int) -> float:
    """The cache-read rate of the nearest call in the thread that has one.
    FALLBACK-OK: interfaces.md QRY-43a — a reading call with no cache read of its own has no
    cache-read rate; the nearest call's rate stands in for its re-reads."""
    for d in range(1, len(calls)):
        if k - d >= 0 and calls[k - d].cr_rate:
            return calls[k - d].cr_rate
        if k + d < len(calls) and calls[k + d].cr_rate:
            return calls[k + d].cr_rate
    return 0.0


def _row_kinds(o: Mapping[str, Any]) -> wire.CostKinds:
    """`cost_kinds` without a thread position (a duplicate call): one exact item per kind that
    has tokens, closed by `_kind` so the parts still sum to the kind. Item USD falls to 0 when
    the stored part is null — FALLBACK-OK: interfaces.md QRY-43b — a duplicate carries only its
    stored parts, and a null part prices 0."""
    priced = _has_cost_parts(o)  # the one priced predicate (QRY-43), the same as kinds_of_row
    new_tok = _new_tok(o)
    return wire.CostKinds(
        _kind(
            o["cache_read_tok"],
            o["cost_cache_read_usd"] if priced else None,
            [wire.CostKindItem("reread", o["cache_read_tok"], o["cost_cache_read_usd"] or 0.0, False)]
            if o["cache_read_tok"]
            else [],
        ),
        _kind(
            new_tok,
            _new_usd(o, priced),
            [wire.CostKindItem("input", o["in_tok"], o["cost_in_usd"] or 0.0, False)] if o["in_tok"] else [],
        ),
        _kind(
            o["out_tok"],
            o["cost_out_usd"] if priced else None,
            [
                wire.CostKindItem(
                    "thinking",
                    o["reasoning_tok"],
                    (o["reasoning_tok"] or 0) * _rate(o["cost_out_usd"], o["out_tok"]),
                    False,
                )
            ]
            if o["reasoning_tok"]
            else [],
        ),
    )


def _kind(tok: int | None, usd: float | None, items: list[wire.CostKindItem]) -> wire.CostKind:
    """Close a kind: append the remainder item when the named parts miss the kind, then the
    kind totals and its blended rate (USD per Mtok)."""
    rest_tok = (tok or 0) - sum(i.tok for i in items)
    rest_usd = (usd or 0.0) - sum(i.usd for i in items)
    if abs(rest_tok) > 1e-9 or abs(rest_usd) > 1e-12:
        items.append(wire.CostKindItem("remainder", rest_tok, rest_usd, True))
    rate = usd / tok * 1e6 if usd is not None and tok else None
    return wire.CostKind(tok, usd, rate, items)


# ── session agent totals (API-20) ────────────────────────────────────────────


def agent_totals(conn: sqlite3.Connection, root: int) -> list[wire.AgentTotal]:
    """The main thread, then every subagent engagement of the session (start order)."""
    session_op = conn.execute("SELECT op_id FROM ops WHERE rowid = ?", (root,)).fetchone()[0]
    main_where = "thread_rowid = (SELECT op_rowid FROM sessions WHERE rowid = ?)"
    out = [
        wire.AgentTotal(
            op=session_op,
            name="main thread",
            agent_type=None,
            model=_dominant_model(conn, main_where, (root,)),
            calls=_n_calls(conn, main_where, (root,)),
            cost_usd=_cost(conn, main_where, (root,)),
            kinds=kinds_sql(conn, main_where, (root,)),
            spawned_by=None,
        )
    ]
    for e in conn.execute(
        "SELECT e.rowid, e.op_id, e.agent_type, e.agent_name, e.caused_by_rowid, "
        "       c.op_id AS cause_op, t.op_id AS cause_turn, e.start_ms FROM ops e "
        "LEFT JOIN ops c ON c.rowid = e.caused_by_rowid "
        "LEFT JOIN ops t ON t.rowid = c.attr_turn_rowid "
        "WHERE e.root_rowid = ? AND e.kind = 'engagement' ORDER BY e.start_ms, e.op_id",
        (root,),
    ).fetchall():
        where, args = "thread_rowid = ?", (e["rowid"],)
        # FALLBACK-OK: rows.py _agent_row — a missing agent name falls to the type, then "agent"
        name = e["agent_name"] or e["agent_type"] or "agent"
        out.append(
            wire.AgentTotal(
                op=e["op_id"],
                name=name,
                agent_type=e["agent_type"],
                model=_dominant_model(conn, where, args),
                calls=_n_calls(conn, where, args),
                cost_usd=_cost(conn, where, args),
                kinds=kinds_sql(conn, where, args),
                spawned_by=(
                    wire.SpawnedBy(e["cause_op"], e["cause_turn"]) if e["cause_op"] is not None else None
                ),
            )
        )
    return out


def _n_calls(conn: sqlite3.Connection, where: str, args: Sequence[Any]) -> int:
    return conn.execute(
        f"SELECT count(*) FROM ops WHERE kind = 'llm_call' AND duplicate_of IS NULL AND {where}", args
    ).fetchone()[0]


def _cost(conn: sqlite3.Connection, where: str, args: Sequence[Any]) -> float | None:
    return conn.execute(
        f"SELECT total(cost_usd) FROM ops WHERE kind = 'llm_call' AND duplicate_of IS NULL AND {where}",
        args,
    ).fetchone()[0]


def _dominant_model(conn: sqlite3.Connection, where: str, args: Sequence[Any]) -> str | None:
    """The model the calls of `where` spent most on (ties by name; null when they carry none)."""
    r = conn.execute(
        f"SELECT model FROM ops WHERE kind = 'llm_call' AND duplicate_of IS NULL AND {where} "
        "GROUP BY model ORDER BY total(cost_usd) DESC, model LIMIT 1",
        args,
    ).fetchone()
    return r[0] if r is not None else None
