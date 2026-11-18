"""T1161 G1: the sizes the cost estimates need — thinking count and character measurements.

Synthetic Claude transcripts through the real adapter (`test_adapter_claude.build`), exact
hand-derived values, plus one round trip through the store that proves the schema 14 columns
carry what the adapter measured.
"""

from __future__ import annotations

import sqlite3

from test_adapter_claude import assistant, build, ops, result, stamp, tool, user

from botsworth import stream
from botsworth.store import ingest

# "Base directory for this skill: /skills/demo" (43) + "\n\n" (2) + "the body" (8)
SKILL_BODY = "Base directory for this skill: /skills/demo\n\nthe body"
SKILL_BODY_CHARS = 53
# {"file_path":"/repo/a"} and {"skill":"demo"} as compact JSON
READ_INPUT_CHARS = 23
SKILL_INPUT_CHARS = 16


def sized_transcript():
    return [
        user("u0", 0, "hi there"),  # 8 -> call r1 new_chars
        assistant(
            "r1", 1, content=[{"type": "text", "text": "abc"}, tool("t1", "Read", file_path="/repo/a")]
        ),
        result("t1", 2, "output!"),  # 7 -> call r2 new_chars; t1 result_chars
        user("m1", 3, "reminder text", isMeta=True),  # 13 -> call r2 new_chars
        assistant("r2", 4, content=[tool("t2", "Skill", skill="demo"), {"type": "text", "text": "zz"}]),
        result("t2", 5, "stub"),  # 4 -> call r3 new_chars; t2 result_chars base
        user("m2", 6, [{"type": "text", "text": SKILL_BODY}], isMeta=True),  # 53 -> r3; t2 skill body
        assistant(
            "r3", 7, content=[{"type": "text", "text": "done"}, tool("t3", "Read", file_path="/repo/b")]
        ),
        user("u9", 8, "trailing"),  # after the last call: belongs to no call
    ]


def by_rid(b):
    return {op.op_id.rsplit("/", 1)[1]: op for op in ops(b, "llm_call")}


def by_tool(b):
    return {op.op_id.rsplit("/", 1)[1]: op for op in ops(b, "tool_call")}


def test_call_sizes_out_chars_and_new_chars(tmp_path):
    calls = by_rid(build(tmp_path, sized_transcript()))
    assert (calls["r1"].out_text_chars, calls["r1"].out_tool_chars, calls["r1"].new_chars) == (3, 23, 8)
    # "output!" (7) + "reminder text" (13) entered between r1 and r2
    assert (calls["r2"].out_text_chars, calls["r2"].out_tool_chars, calls["r2"].new_chars) == (2, 16, 20)
    # "stub" (4) + the skill body record (53) entered between r2 and r3
    assert (calls["r3"].out_text_chars, calls["r3"].out_tool_chars, calls["r3"].new_chars) == (4, 23, 57)


def test_tool_sizes_input_chars_result_chars_and_skill_body(tmp_path):
    tools = by_tool(build(tmp_path, sized_transcript()))
    assert (tools["t1"].input_chars, tools["t1"].result_chars) == (23, 7)
    # the Skill's result carries the stub (4) plus its body record (53)
    assert (tools["t2"].input_chars, tools["t2"].result_chars) == (16, 57)
    # {"file_path":"/repo/b"} = 23; no result record -> result_chars NULL
    assert (tools["t3"].input_chars, tools["t3"].result_chars) == (23, None)


def test_reasoning_tok_reads_the_nested_output_tokens_details(tmp_path):
    rec = assistant("r", 1, content=[{"type": "thinking", "thinking": "why"}])
    rec["message"]["usage"]["output_tokens_details"] = {"thinking_tokens": 42}
    (call,) = ops(build(tmp_path, [user("u"), rec]), "llm_call")
    assert call.reasoning_tok == 42


def test_reasoning_tok_is_null_without_the_details_block(tmp_path):
    rec = assistant("r", 1)
    rec["message"]["usage"]["thinking_tokens"] = 42  # not a Claude Code usage field
    (call,) = ops(build(tmp_path, [user("u"), rec]), "llm_call")
    assert call.reasoning_tok is None


def test_sizes_count_a_repeated_tool_use_once_and_reach_attachments(tmp_path):
    b = build(
        tmp_path,
        [
            assistant("r1", 1, content=[tool("t1", "Read", file_path="/repo/a")]),
            assistant("r1", 2, content=[tool("t1", "Read", file_path="/repo/a")]),  # same id again
            {
                "type": "attachment",
                "attachment": {"type": "file"},
                "timestamp": stamp(3),
                "rendered": [{"type": "text", "content": "attach"}],
            },
            user("u", 4, "next"),
            assistant("r2", 5, content=[{"type": "text", "text": "ok"}]),
            user("u9", 6, "trailing"),
        ],
    )
    calls = by_rid(b)
    assert (calls["r1"].out_text_chars, calls["r1"].out_tool_chars) == (0, 23)
    # "attach" (6) + "next" (4); the trailing record after r2 belongs to no call
    assert calls["r2"].new_chars == 10
    (t1,) = ops(b, "tool_call")
    assert t1.input_chars == 23


def test_sizes_keep_call_positions_of_dropped_synthetic_groups(tmp_path):
    b = build(
        tmp_path,
        [
            user("u0", 0, "ask"),
            assistant("rs", 1, model="<synthetic>"),  # dropped; still occupies call position 1
            user("u1", 2, "between"),
            assistant("r2", 3, content=[{"type": "text", "text": "ok"}]),
        ],
    )
    (call,) = ops(b, "llm_call")
    assert call.new_chars == 7  # "between" entered after call 1's records, so before r2


def test_sizes_round_trip_through_the_store(tmp_path):
    b = build(tmp_path, sized_transcript())
    db = tmp_path / "s.db"
    ingest.ingest([b], db=db)
    conn = ingest.open_store(db)
    conn.row_factory = sqlite3.Row
    calls = conn.execute(
        "SELECT op_id, out_text_chars, out_tool_chars, new_chars FROM ops_v"
        " WHERE kind='llm_call' ORDER BY start_ms"
    ).fetchall()
    assert [(c["out_text_chars"], c["out_tool_chars"], c["new_chars"]) for c in calls] == [
        (3, 23, 8),
        (2, 16, 20),
        (4, 23, 57),
    ]
    tools = conn.execute(
        "SELECT op_id, input_chars, result_chars FROM ops_v WHERE kind='tool_call' ORDER BY start_ms"
    ).fetchall()
    assert [(t["input_chars"], t["result_chars"]) for t in tools] == [
        (23, 7),
        (16, 57),
        (23, None),
    ]
    conn.close()


def test_stream_rejects_misplaced_size_fields(tmp_path):
    b = build(tmp_path, sized_transcript())
    assert stream.defects(b) == []
    call = next(o for o in ops(b, "llm_call"))
    tool = next(o for o in ops(b, "tool_call"))
    turn = next(o for o in b.ops if o.kind == "turn")
    tool.out_text_chars, tool.out_tool_chars, tool.new_chars = 1, 1, 1  # llm_call fields off a tool_call
    call.input_chars, call.result_chars = 1, 1  # tool_call fields off an llm_call
    turn.new_chars = 1  # and off a container
    ds = stream.defects(b)
    assert len(ds) == 6 and {d.kind for d in ds} == {"kind_field"}
    assert sorted(d.detail for d in ds) == [
        "input_chars set on llm_call",
        "new_chars set on tool_call",
        "new_chars set on turn",
        "out_text_chars set on tool_call",
        "out_tool_chars set on tool_call",
        "result_chars set on llm_call",
    ]
    tool.out_text_chars = tool.out_tool_chars = tool.new_chars = None
    call.input_chars = call.result_chars = None
    turn.new_chars = None
    assert stream.defects(b) == []
