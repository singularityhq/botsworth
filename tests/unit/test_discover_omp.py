"""omp discovery: every file gets one kind, and bundle membership follows kinds (T1152 design A2)."""

import json
import os
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import pytest

from botsworth import pipeline, pointer
from botsworth.adapters import get
from botsworth.adapters.omp import discover
from botsworth.cli import main as cli

FIXTURE = Path(__file__).parents[1] / "fixtures" / "omp_kinds"
ADAPTER = get("omp")


def iso(ms):
    return datetime.fromtimestamp(ms / 1000, UTC).isoformat().replace("+00:00", "Z")


def write(path: Path, records: list[dict]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(json.dumps(r) for r in records) + "\n")
    return path


def names(paths, root=FIXTURE):
    return [Path(p).relative_to(root).as_posix() for p in paths]


def test_bundle_membership_by_kind():
    s = discover.scan(FIXTURE)
    main = FIXTURE / "-root" / "2026-09-24T15-17-53-972Z_main.jsonl"
    two = FIXTURE / "-root" / "2026-09-24T16-00-00-000Z_two.jsonl"
    assert [r.bundle_id for r in s.refs] == ["main1", "two1"]
    assert s.refs[0].files == (
        main,
        *sorted(
            [
                main.with_suffix("") / "Kid.jsonl",
                main.with_suffix("") / "KidLegacy.jsonl",
                main.with_suffix("") / "sub.jsonl",
                main.with_suffix("") / "sub" / "Leaf.jsonl",
            ]
        ),
    )
    assert s.refs[1].files == (two, two.with_suffix("") / "changes.jsonl")


def test_journal_counted_and_not_a_member():
    s = discover.scan(FIXTURE)
    journal = FIXTURE / "-root" / "2026-09-24T15-17-53-972Z_main" / "changes.jsonl"
    assert s.skipped[discover.FileKind.JOURNAL] == 1
    assert journal not in s.refs[0].files
    assert journal not in s.unknown


def test_audit_names_skipped_kinds_and_unknown_paths():
    audit = ADAPTER.audit(FIXTURE)
    assert audit.skipped == {"NOT_TRANSCRIPT": 5, "JOURNAL": 1}
    assert set(audit.unknown) == {
        "stray.jsonl",
        "-root/TitleOnly.jsonl",
        "-root/LonelyDir/Kid.jsonl",
        "-root/2026-09-24T15-17-53-972Z_main/Orphan/Orphan.jsonl",
    }


def test_probe_is_not_called_for_non_transcript_kinds(monkeypatch):
    opened = []
    real = discover._probe

    def probe(path):
        opened.append(path)
        return real(path)

    monkeypatch.setattr(discover, "_probe", probe)
    s = discover.scan(FIXTURE)
    session_dir = FIXTURE / "-root" / "2026-09-24T15-17-53-972Z_main"
    artifacts = {
        session_dir / "notes.md",
        session_dir / "run.log",
        session_dir / "blobs" / "x.bin",
        session_dir / ".Kid.jsonl.lock.os",
        session_dir / ".Kid.jsonl.tombstone",
    }
    assert s.skipped[discover.FileKind.NOT_TRANSCRIPT] == 5
    assert not artifacts & set(opened)
    assert not artifacts & {p for r in s.refs for p in r.files}


def test_unknown_cases_are_named_and_not_members():
    s = discover.scan(FIXTURE)
    session_dir = FIXTURE / "-root" / "2026-09-24T15-17-53-972Z_main"
    assert set(names(s.unknown)) == {
        "stray.jsonl",  # header-bearing, neither at L1 nor under a session dir
        "-root/TitleOnly.jsonl",  # MAIN position, no header
        "-root/LonelyDir/Kid.jsonl",  # session dir with no owner main file
        "-root/2026-09-24T15-17-53-972Z_main/Orphan/Orphan.jsonl",  # layout owner missing
    }
    assert session_dir / "Orphan" / "Orphan.jsonl" in s.unknown
    assert not {p for r in s.refs for p in r.files} & set(s.unknown)


def test_parent_session_empty_string_is_a_child_kind(tmp_path):
    root = tmp_path / "sessions"
    main = write(
        root / "-proj" / "s.jsonl",
        [
            {"type": "title", "title": "t"},
            {"type": "session", "version": 3, "id": "S", "timestamp": iso(1_790_263_073_972)},
        ],
    )
    kid = write(
        main.with_suffix("") / "Kid.jsonl",
        [
            {"type": "title", "title": "k"},
            {
                "type": "session",
                "version": 3,
                "id": "K",
                "timestamp": iso(1_790_263_073_973),
                "parentSession": "",
            },
        ],
    )
    assert discover._classify(kid, root)[0] is discover.FileKind.CHILD


def test_changes_jsonl_without_journal_records_is_unknown(tmp_path):
    root = tmp_path / "sessions"
    main = write(
        root / "-proj" / "s.jsonl",
        [
            {"type": "title", "title": "t"},
            {"type": "session", "version": 3, "id": "S", "timestamp": iso(1_790_263_073_972)},
        ],
    )
    changes = write(main.with_suffix("") / "changes.jsonl", [{"type": "title", "title": "t"}])
    empty_main = write(
        root / "-proj" / "s2.jsonl",
        [
            {"type": "title", "title": "t"},
            {"type": "session", "version": 3, "id": "S2", "timestamp": iso(1_790_263_073_972)},
        ],
    )
    empty = empty_main.with_suffix("") / "changes.jsonl"
    empty.parent.mkdir()
    empty.write_text("")
    s = discover.scan(root)
    assert [r.files for r in s.refs] == [(main,), (empty_main,)]
    assert s.unknown == [changes, empty]
    assert s.skipped[discover.FileKind.JOURNAL] == 0


def test_conflicting_second_header_rejects_the_bundle(tmp_path):
    root = tmp_path / "sessions"
    write(
        root / "-proj" / "s.jsonl",
        [
            {"type": "title", "title": "t"},
            {"type": "session", "version": 3, "id": "A", "timestamp": iso(1_790_263_073_972)},
            {"type": "session", "version": 3, "id": "B", "timestamp": iso(1_790_263_073_973)},
        ],
    )
    (ref,) = discover.scan(root).refs
    with pytest.raises(ValueError, match="conflicting session header"):
        ADAPTER.build(ref, None)


def test_repeated_session_header_with_the_same_id_is_accepted(tmp_path):
    root = tmp_path / "sessions"
    header = {"type": "session", "version": 3, "id": "A", "timestamp": iso(1_790_263_073_972)}
    write(root / "-proj" / "s.jsonl", [{"type": "title", "title": "t"}, header, dict(header)])
    (ref,) = discover.scan(root).refs
    assert ADAPTER.build(ref, None).session_id == "A"


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads a mode-000 file")
def test_unreadable_file_is_reported_unreadable_and_the_run_completes(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(pipeline, "LIVE_WINDOW_MS", -3_600_000)
    root = tmp_path / "sessions"
    main = write(
        root / "-proj" / "s.jsonl",
        [
            {"type": "title", "title": "t"},
            {"type": "session", "version": 3, "id": "S", "timestamp": iso(1_790_263_073_972), "cwd": "/proj"},
        ],
    )
    secret = write(
        main.with_suffix("") / "Secret.jsonl",
        [
            {"type": "title", "title": "s"},
            {"type": "session", "version": 3, "id": "Secret", "timestamp": iso(1_790_263_073_973)},
        ],
    )
    secret.chmod(0)
    monkeypatch.setitem(pointer.DEFAULT_ROOTS, "omp", root)
    code = cli.main(["--db", str(tmp_path / "s.db"), "ingest", "--provider", "omp"])
    captured = capsys.readouterr()
    rep = json.loads(captured.out)["providers"]["omp"]
    error = "Permission denied"
    assert code == 0
    assert rep["unreadable"] == [{"path": "-proj/s/Secret.jsonl", "error": error}]
    assert str(secret) not in rep["unreadable"][0]["error"]
    assert rep["unknown"] == []
    assert (rep["discovered"], rep["rebuilt"], rep["rejected"]) == (1, 1, [])
    assert f"warning: skipped -proj/s/Secret.jsonl ({error})" in captured.err.splitlines()


def test_end_to_end_session_with_changes_jsonl_ingests(tmp_path, monkeypatch):
    monkeypatch.setattr(pipeline, "LIVE_WINDOW_MS", -3_600_000)
    report = pipeline.run(["omp"], {"omp": FIXTURE}, db=tmp_path / "s.db")
    rep = report["providers"]["omp"]
    assert (rep["discovered"], rep["rebuilt"], rep["rejected"]) == (2, 2, [])
    conn = sqlite3.connect(tmp_path / "s.db")
    try:
        sessions = dict(conn.execute("SELECT session_id, n_engagements FROM sessions WHERE provider='omp'"))
    finally:
        conn.close()
    assert sessions == {"main1": 4, "two1": 1}
