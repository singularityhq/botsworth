"""T1161 G2: the cost kinds, carry, compaction and agents the API serves.

Every guarantee of `query/views/costs.py` and the new wire fields gets a test here: the three
kinds sum to the row's cost (1e-9), agents sum to the session, a turn's calls + agent rows sum
to the turn (its `cost_usd` includes subagents), the carry matches the proven method's numbers
on a hand-derived transcript, a compaction row's `way`/`cost_est_usd` come from the
`isCompactSummary` record, and `CallDetail.cost_kinds` parts sum exactly to their kind.
"""

# ruff: noqa: F811
import importlib
import shutil
import sqlite3
from pathlib import Path

from qstore import qstore  # noqa: F401 (the QF fixture)
from qstore_ids import SAGENTS, turn
from test_adapter_claude import assistant, build, result, stamp, tool, user

from botsworth import pipeline
from botsworth.query.views import costs as costs_view
from botsworth.store import ingest

Q = importlib.import_module("botsworth.query")  # the module; `botsworth.query` also names a function
TOL = 1e-9

# "summary text" (12) as the isCompactSummary record the boundary is followed by
SUMMARY = "summary text"
SUMMARY_CHARS = 12
COMP_META = {"trigger": "manual", "preTokens": 223000, "postTokens": 1994, "durationMs": 487}


def cost_transcript():
    return [
        user("u0", 0, "hi there"),  # 8 -> r1 new_chars
        assistant(
            "r1", 1, content=[{"type": "text", "text": "abc"}, tool("t1", "Read", file_path="/repo/a")]
        ),
        result("t1", 2, "output!"),  # 7 -> r2 new_chars; t1 result
        assistant("r2", 3, content=[tool("t2", "Skill", skill="demo"), {"type": "text", "text": "zz"}]),
        result("t2", 4, "stub"),  # 4 -> r3 new_chars; t2 result
        assistant(
            "r3", 5, content=[{"type": "text", "text": "done"}, tool("t3", "Read", file_path="/repo/b")]
        ),
        result("t3", 6, "ok!"),  # 3 + the summary below -> r4 new_chars; t3 result
        {
            "type": "system",
            "uuid": "comp",
            "timestamp": stamp(7),
            "subtype": "compact_boundary",
            "compactMetadata": COMP_META,
        },
        dict(
            type="user",
            uuid="sum",
            timestamp=stamp(8),
            cwd="/repo",
            message={"content": SUMMARY},
            isCompactSummary=True,
        ),  # fmt: skip
        assistant("r4", 9, content=[{"type": "text", "text": "end"}]),
    ]


def cost_store(tmp_path):
    b = build(tmp_path, cost_transcript())
    db = tmp_path / "costs.db"
    ingest.ingest([b], db=db)
    return db


def kind_sum(k):
    return (k.reread.usd or 0.0) + (k.new.usd or 0.0) + (k.wrote.usd or 0.0)


def main_turn_of(db, session="claude_code/s1/session/-"):
    """The op id of the session's only main turn."""
    items = Q.session_turns(session, db=db).items
    turns = [i for i in items if i.type == "turn"]
    assert len(turns) == 1, [i.type for i in items]
    return turns[0].turn


def root_of(db):
    """The pointer root the fixture's `src://` paths are relative to."""
    return db.parent


def test_call_kinds_sum_to_the_call_cost(tmp_path):
    db = cost_store(tmp_path)
    rows = Q.turn_rows(main_turn_of(db), db=db)
    calls = [r for r in rows.rows if r.type == "call"]
    assert len(calls) == 4
    for c in calls:
        assert abs(kind_sum(c.kinds) - c.cost_usd) < TOL, c.id
    # the default fixture usage: in 10, cache read 5000, write 5m 1000, out 200
    c1 = calls[0]
    assert (c1.kinds.reread.tok, c1.kinds.new.tok, c1.kinds.wrote.tok) == (5000, 1010, 200)
    assert abs(c1.kinds.reread.usd - 0.0015) < TOL
    assert abs(c1.kinds.new.usd - 0.00378) < TOL
    assert abs(c1.kinds.wrote.usd - 0.003) < TOL


def test_session_agents_sum_to_the_session_cost(tmp_path):
    db = cost_store(tmp_path)
    d = Q.session_detail("claude_code/s1/session/-", db=db)
    assert len(d.agents) == 1  # the main thread only
    total = sum(a.cost_usd for a in d.agents)
    assert abs(total - d.session.cost.cost_usd) < TOL
    assert abs(kind_sum(d.kinds) - d.session.cost.cost_usd) < TOL
    a = d.agents[0]
    assert (a.name, a.agent_type, a.calls) == ("main thread", None, 4)
    assert a.spawned_by is None


def test_turn_cost_includes_agents_and_its_kinds_match(qstore):
    rows = Q.turn_rows(turn(SAGENTS, 0), db=qstore)
    t = rows.turn
    calls = sum(r.cost_usd for r in rows.rows if r.type == "call")
    agents = sum(r.cost_usd for r in rows.rows if r.type == "agent")
    assert abs(calls + agents - t.cost_usd) < TOL  # QRY-31 invariant
    # the turn's cost_usd is the attributed cost: subagents included (cost_main is without them)
    assert abs((t.cost_usd or 0.0) - (t.cost_main or 0.0) - agents) < TOL
    d = Q.session_detail("sagents", db=qstore)
    assert len(d.agents) > 1
    assert abs(sum(a.cost_usd for a in d.agents) - d.session.cost.cost_usd) < TOL
    assert d.agents[0].name == "main thread"
    assert any(a.spawned_by is not None for a in d.agents[1:])


def test_carry_matches_the_method_on_a_hand_derived_transcript(tmp_path):
    db = cost_store(tmp_path)
    rows = Q.turn_rows(main_turn_of(db), db=db)
    tools = {r.id.rsplit("/", 1)[-1]: r for r in rows.rows if r.type == "tool"}
    # t1 (call 1): request 23 chars x out-ratio 200/26; result 7 chars x r2's write ratio 800/7;
    # one re-read (call 3, the last before the compaction), at the reading call's own rate
    t1 = tools["t1"]
    assert t1.carry is not None
    req = 23 * 200 / 26
    res = 7 * (800 / 7)
    assert abs(t1.carry.request_tok - req) < TOL
    assert abs(t1.carry.result_tok - res) < TOL
    assert abs(t1.carry.request_usd - req * (15e-6 + 3.75e-6)) < TOL
    assert abs(t1.carry.result_usd - res * 3.75e-6) < TOL
    assert (t1.carry.reads, t1.carry.read_first_call, t1.carry.read_last_call) == (1, 3, 3)
    assert abs(t1.carry.reread_usd - (req + res) * 3e-7) < TOL
    assert abs(t1.carry.total_usd - t1.carry.request_usd - t1.carry.result_usd - t1.carry.reread_usd) < TOL
    # t2 (call 2): its re-reads stop at the compaction's call-before (call 3), before call 4
    t2 = tools["t2"]
    assert t2.carry is not None
    assert (t2.carry.reads, t2.carry.read_first_call) == (0, None)
    assert abs(t2.carry.request_tok - 16 * 200 / 18) < TOL
    assert abs(t2.carry.result_tok - 4 * (800 / 4)) < TOL
    assert t2.carry.reread_usd == 0.0


def call_with_cr(rid, second, cr, content):
    """An assistant record whose usage carries `cr` cache-read tokens (0 is a real logged value)."""
    rec = assistant(rid, second, content=content)
    rec["message"]["usage"]["cache_read_input_tokens"] = cr
    return rec


def test_rereads_bill_at_the_reading_calls_rates_with_the_nearest_fallback(tmp_path):
    # r1 carries the tool; r2 and r3 log cache read 0 (no rate of their own); r4 reads again.
    # Each re-read is paid by the reading call: r3 falls back to the nearest call with a rate
    # (r4), r4 uses its own — so reread_usd = (req + res) x (2 x r4's rate), not 0.
    records = [
        user("u0", 0, "hi there"),
        call_with_cr("r1", 1, 0, [{"type": "text", "text": "abc"}, tool("t1", "Read", file_path="/repo/a")]),
        result("t1", 2, "output!"),
        call_with_cr("r2", 3, 0, [{"type": "text", "text": "zz"}]),
        call_with_cr("r3", 4, 0, [{"type": "text", "text": "yy"}]),
        call_with_cr("r4", 5, 5000, [{"type": "text", "text": "xx"}]),
    ]
    b = build(tmp_path, records)
    db = tmp_path / "rr.db"
    ingest.ingest([b], db=db)
    rows = Q.turn_rows(main_turn_of(db), db=db)
    t1 = next(r for r in rows.rows if r.type == "tool")
    carry = t1.carry
    assert carry is not None
    req = 23 * 200 / 26
    res = 7 * (800 / 7)
    assert (carry.reads, carry.read_first_call, carry.read_last_call) == (2, 3, 4)
    expected = (req + res) * (3e-7 + 3e-7)  # r3 (nearest: r4) + r4's own rate
    assert abs(carry.reread_usd - expected) < TOL
    assert carry.reread_usd > 0  # the old bug priced a zero-cache-read thread at 0


def test_compaction_row_way_cost_and_the_after_flag(tmp_path):
    db = cost_store(tmp_path)
    rows = Q.turn_rows(main_turn_of(db), db=db, roots={"claude_code": root_of(db)})
    comps = [r for r in rows.rows if r.type == "compaction"]
    assert len(comps) == 1
    comp = comps[0]
    # it sits between the rows of call r3 and call r4 (a tool row may sit in between)
    at = rows.rows.index(comp)
    assert rows.rows[at + 1].type == "call"
    assert comp.way == "summary"
    assert (comp.trigger, comp.pre_tokens, comp.post_tokens, comp.duration_ms) == (
        "manual", COMP_META["preTokens"], COMP_META["postTokens"], COMP_META["durationMs"],
    )  # fmt: skip
    # low estimate: pre_tokens x r3's cache-read rate + summary chars x 0.323 x r3's out rate
    assert abs(comp.cost_est_usd - (223000 * 3e-7 + SUMMARY_CHARS * 0.323 * 15e-6)) < TOL
    assert (comp.read_before, comp.read_after, comp.write_after) == (5000, 5000, 1000)
    after = [r for r in rows.rows if r.type == "call" and r.after_compaction]
    assert [r.id for r in after] == [rows.rows[at + 1].id]
    # without pointer roots there is no summary record to find: the reload reading
    no_roots = Q.turn_rows(main_turn_of(db), db=db)
    comp2 = [r for r in no_roots.rows if r.type == "compaction"][0]
    assert comp2.way == "note" and comp2.cost_est_usd == 0.0


def test_compaction_row_sits_between_the_turns(tmp_path):
    db = cost_store(tmp_path)
    items = Q.session_turns("claude_code/s1/session/-", db=db, roots={"claude_code": root_of(db)}).items
    comps = [i for i in items if i.type == "compaction"]
    assert len(comps) == 1
    at = items.index(comps[0])
    assert items[at - 1].type == "turn" and (at + 1 == len(items) or items[at + 1].type == "turn")


def test_cost_kinds_parts_sum_exactly_to_their_kind(tmp_path):
    db = cost_store(tmp_path)
    calls = [r for r in Q.turn_rows(main_turn_of(db), db=db).rows if r.type == "call"]
    detail = Q.detail(calls[1].id, db=db)  # r2: text + one tool request, one tool result before it
    for kind in (detail.cost_kinds.reread, detail.cost_kinds.new, detail.cost_kinds.wrote):
        assert abs(sum(i.usd for i in kind.items) - (kind.usd or 0.0)) < TOL
        assert abs(sum(i.tok for i in kind.items) - (kind.tok or 0)) < TOL
    wrote = detail.cost_kinds.wrote.items
    assert [(i.label_key, i.estimated) for i in wrote] == [("text", True), ("tool_request", True)]
    assert wrote[1].op is not None and wrote[1].op.endswith("/t2")
    new = detail.cost_kinds.new.items
    labels = [(i.label_key, i.estimated, i.op) for i in new]
    assert labels[0][0] == "input" and labels[0][1] is False  # uncached input is exact
    assert any(k == "tool_result" and op and op.endswith("/t1") for k, _, op in labels)
    assert labels[-1][0] == "remainder"
    assert detail.usage_src.startswith("src://claude_code/")
    # the kinds of the detail row are the call's own kinds
    assert abs(kind_sum(detail.kinds) - detail.cost_usd) < TOL


def test_no_negative_estimate_when_cache_write_is_below_previous_output(tmp_path):
    """QRY-43a: cache write below the previous call's output gives a 0 write ratio, never a negative one."""
    rows = [
        assistant("n1", 1, out=5000, content=[tool("t1", "Read", file_path="/repo/a")]),
        result("t1", 2, "0123456789"),  # 10 chars: r2's new_chars
        assistant("n2", 3, out=100, content=[{"type": "text", "text": "ok"}]),  # cache write 1000 < 5000
    ]
    b = build(tmp_path, rows)
    db = tmp_path / "negative.db"
    ingest.ingest([b], db=db)
    calls = [r for r in Q.turn_rows(main_turn_of(db), db=db).rows if r.type == "call"]
    detail = Q.detail(calls[1].id, db=db)
    for kind in (detail.cost_kinds.new, detail.cost_kinds.wrote):
        for item in kind.items:
            assert item.tok >= 0, item
            assert item.usd >= -TOL, item
        assert abs(sum(i.usd for i in kind.items) - (kind.usd or 0.0)) < TOL
    result_items = [i for i in detail.cost_kinds.new.items if i.label_key == "tool_result"]
    assert len(result_items) == 1 and result_items[0].tok == 0 and result_items[0].usd == 0
    tool_row = [r for r in Q.turn_rows(main_turn_of(db), db=db).rows if r.type == "tool"][0]
    assert tool_row.carry is not None and tool_row.carry.result_tok == 0
    assert tool_row.carry.total_usd >= 0


# FU2 item 8: an omp call that reports only a total (usage.cost holds "total" only) is the
# reported-only state of QRY-43 — cost parts all null while cost_usd stays.
OMP_REPORTED = Path(__file__).parents[1] / "fixtures" / "omp_reported"


def omp_reported_store(tmp_path):
    root = tmp_path / "omp"
    shutil.copytree(OMP_REPORTED, root)
    db = tmp_path / "reported.db"
    pipeline.run(["omp"], {"omp": root}, db=db)
    return db


def test_a_reported_only_total_is_unpriced_in_the_call_detail(tmp_path):
    """QRY-43: a reported-only total (omp) has no parts, so every kind USD is null while `cost_usd`
    stays — the same priced state in `cost_kinds`, `_row_kinds` and the row's own kinds."""
    db = omp_reported_store(tmp_path)
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    call = conn.execute("SELECT * FROM ops WHERE op_id = 'omp/rep1/llm_call/main@L6'").fetchone()
    assert call["cost_usd"] == 0.21
    assert all(
        call[c] is None
        for c in ("cost_in_usd", "cost_cache_read_usd", "cost_out_usd", "cost_cache_write_usd")
    )  # reported only, no parts

    detail = Q.detail(call["op_id"], db=db)  # the second call: cost_kinds runs its threaded path (i > 0)
    assert detail.cost_usd == 0.21
    for k in (detail.kinds.reread, detail.kinds.new, detail.kinds.wrote):
        assert k.usd is None  # kinds_of_row: a row without parts is unpriced
    kinds = (detail.cost_kinds.reread, detail.cost_kinds.new, detail.cost_kinds.wrote)
    assert [k.usd for k in kinds] == [None, None, None]  # the call detail agrees with the row
    assert [k.tok for k in kinds] == [110, 21, 3]  # the kinds exist; only their USD is null

    # the duplicate-call path of `cost_kinds` prices the same row the same way (the omp adapter
    # never marks a duplicate, so no fixture reaches it through the store)
    dup = costs_view._row_kinds(call)
    assert (dup.reread.usd, dup.new.usd, dup.wrote.usd) == (None, None, None)
