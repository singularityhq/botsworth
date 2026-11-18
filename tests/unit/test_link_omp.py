"""omp linking: layout owner, parentSession assertion, evidence-only cause (T1152 design A3)."""

import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import pytest

from botsworth import pipeline
from botsworth.adapters import BundleRejected, get
from botsworth.adapters.omp import records
from botsworth.adapters.omp.adapter import build_with_stats
from botsworth.adapters.omp.records import IGNORED
from botsworth.adapters.omp.tree import link_files

T = 1_790_263_073_972  # epoch ms
ADAPTER = get("omp")


def iso(ms):
    return datetime.fromtimestamp(ms / 1000, UTC).isoformat().replace("+00:00", "Z")


def header(sid, ms, parent=None):
    rec = {"type": "session", "version": 3, "id": sid, "timestamp": iso(ms), "cwd": "/proj"}
    if parent is not None:
        rec["parentSession"] = parent
    return rec


def write(path: Path, records: list[dict]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(json.dumps(r) for r in records) + "\n")
    return path


def user(ms):
    return {
        "type": "message",
        "id": f"u{ms}",
        "parentId": None,
        "timestamp": iso(ms),
        "message": {"role": "user", "content": [{"type": "text", "text": "synthetic ask"}]},
    }


def assistant(ms, calls=()):
    return {
        "type": "message",
        "id": f"a{ms}",
        "parentId": None,
        "timestamp": iso(ms),
        "message": {
            "role": "assistant",
            "content": [
                {"type": "toolCall", "id": cid, "name": name, "arguments": args} for cid, name, args in calls
            ],
            "provider": "anthropic",
            "model": "synth-model",
            "timestamp": ms,
            "completedAt": ms,
            "duration": 0,
            "ttft": 0,
        },
    }


def tool_result(ms, call, name, details=None):
    return {
        "type": "message",
        "id": f"r{ms}",
        "parentId": None,
        "timestamp": iso(ms),
        "message": {
            "role": "toolResult",
            "toolCallId": call,
            "toolName": name,
            "content": [],
            "details": details or {},
            "isError": False,
            "timestamp": ms,
        },
    }


def main_file(root: Path, rows=(), sid="S", ms=T) -> Path:
    return write(root / "-proj" / "s.jsonl", [{"type": "title", "title": "t"}, header(sid, ms), *rows])


def child_file(main: Path, stem: str, ms: int, parent=None) -> Path:
    ps = parent if parent is not None else str(main)
    return write(
        main.with_suffix("") / f"{stem}.jsonl",
        [{"type": "title", "title": stem}, header(stem, ms, ps), user(ms + 1)],
    )


def build(root: Path):
    (ref,) = list(ADAPTER.discover(root))
    return ADAPTER.build(ref, None)


def engagements(bundle) -> dict[str, object]:
    return {o.agent_name: o for o in bundle.ops if o.kind == "engagement"}


def test_id_link_from_one_task_call(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(
        root,
        [assistant(T, [("t1", "task", {})]), tool_result(T + 1, "t1", "task", {"results": [{"id": "Kid"}]})],
    )
    child_file(main, "Kid", T + 100)
    kid = engagements(build(root))["Kid"]
    assert (kid.caused_by_basis, kid.caused_by) == ("id", "omp/S/tool_call/t1")
    assert kid.parent == "omp/S/tool_call/t1"


def test_id_link_listed_by_two_task_calls_rejects(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(
        root,
        [
            assistant(T, [("t1", "task", {}), ("t2", "task", {})]),
            tool_result(T + 1, "t1", "task", {"results": [{"id": "Kid"}]}),
            tool_result(T + 2, "t2", "task", {"progress": [{"id": "Kid"}]}),
        ],
    )
    child_file(main, "Kid", T + 100)
    with pytest.raises(BundleRejected, match="child listed by two task calls Kid"):
        build(root)


def test_name_link_from_one_whole_token_eval_before_header(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(
        root,
        [
            assistant(T, [("e1", "eval", {"code": "agent('Named')"})]),
            tool_result(T + 1, "e1", "eval"),
        ],
    )
    child_file(main, "Named", T + 100)
    named = engagements(build(root))["Named"]
    assert (named.caused_by_basis, named.caused_by) == ("name", "omp/S/tool_call/e1")


def test_name_link_with_two_matching_evals_is_none(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(
        root,
        [
            assistant(
                T, [("e1", "eval", {"code": "agent('Twice')"}), ("e2", "eval", {"code": "agent('Twice')"})]
            ),
            tool_result(T + 1, "e1", "eval"),
            tool_result(T + 2, "e2", "eval"),
        ],
    )
    child_file(main, "Twice", T + 100)
    twice = engagements(build(root))["Twice"]
    assert (twice.caused_by_basis, twice.caused_by) == ("none", None)


def test_stem_next_to_word_characters_is_not_a_match(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(
        root,
        [
            assistant(
                T,
                [("e1", "eval", {"code": "agent('NamedToo')"}), ("e2", "eval", {"code": "agent('XNamed')"})],
            ),
            tool_result(T + 1, "e1", "eval"),
            tool_result(T + 2, "e2", "eval"),
        ],
    )
    child_file(main, "Named", T + 100)
    named = engagements(build(root))["Named"]
    assert (named.caused_by_basis, named.caused_by) == ("none", None)


def test_no_evidence_links_none_to_session(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(root, [user(T)])
    child_file(main, "Other", T + 100)
    other = engagements(build(root))["Other"]
    assert (other.caused_by_basis, other.caused_by, other.parent) == ("none", None, "omp/S/session/-")


def test_no_time_heuristic_from_unnamed_eval(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(
        root,
        [assistant(T, [("e1", "eval", {"code": "agent(x)"})]), tool_result(T + 1, "e1", "eval")],
    )
    child_file(main, "Other", T + 100)
    other = engagements(build(root))["Other"]
    assert other.caused_by_basis == "none"
    assert other.caused_by_basis != "time-heuristic"


def test_parent_session_with_foreign_root_passes(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(root, [user(T)], ms=T)
    child_file(main, "Kid", T + 100, parent="/elsewhere/machine/sessions/-proj/s.jsonl")
    assert list(engagements(build(root))) == ["Kid"]


def test_parent_session_tail_mismatch_rejects(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(root, [user(T)], ms=T)
    child_file(main, "Kid", T + 100, parent="/elsewhere/machine/sessions/-proj/other.jsonl")
    with pytest.raises(BundleRejected, match="parentSession mismatch -proj/s/Kid.jsonl"):
        build(root)


def test_parent_session_empty_string_rejects_as_a_mismatch(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(root, [user(T)], ms=T)
    child_file(main, "Kid", T + 100, parent="")
    with pytest.raises(BundleRejected, match="parentSession mismatch -proj/s/Kid.jsonl"):
        build(root)


def test_parent_session_check_holds_a_four_level_chain(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(root, [user(T)])
    a = child_file(main, "A", T + 10)
    b = child_file(a, "B", T + 20)
    child_file(b, "C", T + 30)
    eng = engagements(build(root))
    assert sorted(eng) == ["A", "B", "C"]
    assert [eng[n].spawn_depth for n in ("A", "B", "C")] == [1, 2, 3]
    assert {eng[n].parent for n in ("A", "B", "C")} == {"omp/S/session/-"}


def test_parent_session_that_is_not_a_string_rejects(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(root, [user(T)], ms=T)
    write(
        main.with_suffix("") / "Kid.jsonl",
        [{"type": "session", "version": 3, "id": "Kid", "timestamp": iso(T + 100), "parentSession": 5}],
    )
    with pytest.raises(BundleRejected, match="parentSession not a string -proj/s/Kid.jsonl"):
        build(root)


def test_unreached_member_rejects(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(root, [user(T)])
    orphan = write(main.with_suffix("") / "sub" / "Leaf.jsonl", [header("Leaf", T + 100), user(T + 101)])
    facts = {p: records.parse(records.read_file(p), p) for p in (main, orphan)}
    with pytest.raises(BundleRejected, match="unreached member"):
        link_files(main, facts)


def test_legacy_child_without_parent_session_links_by_layout(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(root, [user(T)], ms=T)
    legacy = write(
        main.with_suffix("") / "Legacy.jsonl",
        [header("legacy1", T + 100), user(T + 101)],
    )
    (ref,) = list(ADAPTER.discover(root))
    assert legacy in ref.files
    node = engagements(build(root))["Legacy"]
    assert (node.caused_by_basis, node.parent) == ("none", "omp/S/session/-")


def test_ignored_types_are_not_unhandled_but_an_unknown_type_is(tmp_path):
    root = tmp_path / "sessions"
    rows = [user(T), assistant(T + 1)]
    rows += [
        {"type": kind, "id": f"i{n}", "parentId": None, "timestamp": iso(T + 2 + n)}
        for n, kind in enumerate(IGNORED)
    ]
    rows.append({"type": "never_seen", "id": "x", "parentId": None, "timestamp": iso(T + 100)})
    main = main_file(root, rows)
    (ref,) = list(ADAPTER.discover(root))
    assert ref.files == (main,)
    _, stats = build_with_stats(ref)
    unhandled = {k: v for k, v in stats.items() if k.startswith("unhandled:")}
    assert unhandled == {"unhandled:never_seen": 1}


def test_pipeline_stores_the_basis_per_engagement(tmp_path):
    root = tmp_path / "sessions"
    main = main_file(
        root,
        [
            user(T),
            assistant(
                T + 1,
                [("t1", "task", {}), ("e1", "eval", {"code": "agent('Named')"})],
            ),
            tool_result(T + 2, "t1", "task", {"results": [{"id": "Kid"}]}),
            tool_result(T + 3, "e1", "eval"),
        ],
    )
    child_file(main, "Kid", T + 100)
    child_file(main, "Named", T + 110)
    child_file(main, "Other", T + 120)
    write(main.with_suffix("") / "Legacy.jsonl", [header("legacy1", T + 130), user(T + 131)])
    pipeline.run(["omp"], {"omp": root}, db=tmp_path / "s.db")
    conn = sqlite3.connect(tmp_path / "s.db")
    try:
        basis = dict(conn.execute("SELECT agent_name, caused_by_basis FROM ops WHERE kind='engagement'"))
    finally:
        conn.close()
    assert basis == {"Kid": "id", "Named": "name", "Other": "none", "Legacy": "none"}
