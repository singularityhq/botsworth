"""Compressed provider files (D62): Claude `.jsonl.gz`, Codex `.jsonl.zst` read like their plain twins."""

import gzip
import json
import shutil
import sqlite3
from pathlib import Path

import pytest
import zstandard

from botsworth import pipeline, pointer
from botsworth.pointer import Bytes, Lines
from botsworth.pricing import Pricer

FIXTURES = Path(__file__).parents[1] / "fixtures"
CODEX_SID = "019f0000-0000-7000-8000-000000000008"


@pytest.fixture(autouse=True)
def no_mtime_live(monkeypatch):
    monkeypatch.setattr(pipeline, "LIVE_WINDOW_MS", -3_600_000)


def claude_tree(tmp_path) -> Path:
    root = tmp_path / "claude"
    shutil.copytree(FIXTURES / "F2" / "project", root / "project")
    return root


def codex_tree(tmp_path) -> Path:
    root = tmp_path / "codex"
    shutil.copytree(FIXTURES / "F8" / "sessions", root / "sessions")
    return root


def rollout(root: Path) -> Path:
    (path,) = (root / "sessions").rglob("*.jsonl")
    return path


def gzip_file(path: Path, *, keep_plain: bool = False, first_line_only: bool = False) -> Path:
    data = path.read_bytes()
    if first_line_only:
        data = data.splitlines(keepends=True)[0]
    out = path.with_name(path.name + ".gz")
    out.write_bytes(gzip.compress(data))
    if not keep_plain:
        path.unlink()
    return out


def zstd_file(
    path: Path, *, keep_plain: bool = False, dest: Path | None = None, first_line_only: bool = False
):
    data = path.read_bytes()
    if first_line_only:
        data = data.splitlines(keepends=True)[0]
    out = (dest or path.parent) / (path.name + ".zst")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(zstandard.ZstdCompressor().compress(data))
    if not keep_plain:
        path.unlink()
    return out


def ingest(tmp_path, provider: str, root: Path, db_name: str = "s.db") -> dict:
    prices = FIXTURES / ("F2" if provider == "claude_code" else "F8") / "prices.json"
    report = pipeline.run([provider], {provider: root}, db=tmp_path / db_name, pricer=Pricer(prices))
    return report["providers"][provider]


def summary(db: Path) -> dict:
    """What a store holds for its sessions: counts and totals, none of which name a source file."""
    conn = sqlite3.connect(db)
    try:
        sessions = conn.execute(
            "SELECT provider, session_id, incl_in_tok, incl_cache_read_tok, incl_cache_write_tok,"
            " incl_out_tok, incl_cost_usd, n_llm_calls, n_tool_calls, n_steps FROM sessions ORDER BY 1, 2"
        ).fetchall()
        counts = {
            t: conn.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in ("ops", "steps", "events")
        }
    finally:
        conn.close()
    return {"sessions": sessions, "counts": counts}


def source_rows(db: Path) -> dict[str, tuple[str, str]]:
    conn = sqlite3.connect(db)
    try:
        return {
            Path(p).name: (b, s)
            for p, b, s in conn.execute("SELECT path, bundle_id, status FROM source_files")
        }
    finally:
        conn.close()


def test_claude_gzip_session_with_gzip_subagent_matches_its_plain_twin(tmp_path):
    plain_root = claude_tree(tmp_path / "plain")
    gz_root = claude_tree(tmp_path / "gz")
    for path in list(gz_root.rglob("*.jsonl")):
        gzip_file(path)

    ingest(tmp_path / "plain", "claude_code", plain_root)
    rep = ingest(tmp_path / "gz", "claude_code", gz_root)

    assert (rep["discovered"], rep["rebuilt"], rep["rejected"]) == (1, 1, [])
    assert rep["unhandled_record_types"] == {}
    expected = summary(tmp_path / "plain" / "s.db")
    assert expected["sessions"][0][2:7] != (0, 0, 0, 0, 0)  # the twin holds real usage and cost
    assert summary(tmp_path / "gz" / "s.db") == expected
    assert source_rows(tmp_path / "gz" / "s.db") == {
        "s1.jsonl.gz": ("claude_code/s1", "settled"),
        "agent-a.jsonl.gz": ("claude_code/s1", "settled"),
        "agent-a.meta.json": ("claude_code/s1", "settled"),
    }


def test_codex_zstd_rollout_matches_its_plain_twin(tmp_path):
    plain_root = codex_tree(tmp_path / "plain")
    zst_root = codex_tree(tmp_path / "zst")
    zstd_file(rollout(zst_root))

    ingest(tmp_path / "plain", "codex", plain_root)
    rep = ingest(tmp_path / "zst", "codex", zst_root)

    assert (rep["discovered"], rep["rebuilt"], rep["rejected"]) == (1, 1, [])
    expected = summary(tmp_path / "plain" / "s.db")
    assert expected["sessions"][0][2:7] != (0, 0, 0, 0, 0)
    assert summary(tmp_path / "zst" / "s.db") == expected


def test_claude_plain_and_gzip_copies_store_the_session_once_from_the_plain_file(tmp_path):
    root = claude_tree(tmp_path)
    agent = root / "project" / "s1" / "subagents" / "agent-a.jsonl"
    # the gzip copies hold only a first line: totals equal to the plain twin prove the plain file was read
    gzip_file(root / "project" / "s1.jsonl", keep_plain=True, first_line_only=True)
    gzip_file(agent, keep_plain=True, first_line_only=True)

    rep = ingest(tmp_path, "claude_code", root)

    assert rep["skipped"] == {"SHADOWED_TRANSCRIPT": 2}
    assert rep["discovered"] == 1
    plain_only = claude_tree(tmp_path / "ref")
    ingest(tmp_path / "ref", "claude_code", plain_only)
    assert summary(tmp_path / "s.db") == summary(tmp_path / "ref" / "s.db")
    assert set(source_rows(tmp_path / "s.db")) == {"s1.jsonl", "agent-a.jsonl", "agent-a.meta.json"}


def test_codex_plain_and_zstd_copies_store_the_thread_once_from_the_plain_file(tmp_path):
    root = codex_tree(tmp_path)
    plain = rollout(root)
    # one zstd copy sorts after the plain file (archived_sessions), one before it (sessions/2026/01/00)
    zstd_file(plain, keep_plain=True, dest=root / "archived_sessions", first_line_only=True)
    zstd_file(plain, keep_plain=True, dest=plain.parent.parent / "00", first_line_only=True)

    rep = ingest(tmp_path, "codex", root)

    assert rep["skipped"] == {"SHADOWED_ROLLOUT": 2}
    ref_root = codex_tree(tmp_path / "ref")
    ingest(tmp_path / "ref", "codex", ref_root)
    assert summary(tmp_path / "s.db") == summary(tmp_path / "ref" / "s.db")
    assert list(source_rows(tmp_path / "s.db")) == [plain.name]


def test_claude_session_stored_plain_then_replaced_by_its_gzip_copy_stays_one_session(tmp_path):
    root = claude_tree(tmp_path)
    ingest(tmp_path, "claude_code", root)
    before = summary(tmp_path / "s.db")

    for path in list(root.rglob("*.jsonl")):
        gzip_file(path)
    rep = ingest(tmp_path, "claude_code", root)

    assert (rep["rebuilt"], rep["rejected"]) == (1, [])
    assert summary(tmp_path / "s.db") == before
    assert source_rows(tmp_path / "s.db") == {
        "s1.jsonl": ("claude_code/s1", "source_missing"),
        "agent-a.jsonl": ("claude_code/s1", "source_missing"),
        "s1.jsonl.gz": ("claude_code/s1", "settled"),
        "agent-a.jsonl.gz": ("claude_code/s1", "settled"),
        "agent-a.meta.json": ("claude_code/s1", "settled"),
    }


def test_codex_rollout_stored_plain_then_replaced_by_its_zstd_copy_stays_one_session(tmp_path):
    root = codex_tree(tmp_path)
    ingest(tmp_path, "codex", root)
    before = summary(tmp_path / "s.db")

    zstd_file(rollout(root))
    rep = ingest(tmp_path, "codex", root)

    assert (rep["rebuilt"], rep["rejected"]) == (1, [])
    assert summary(tmp_path / "s.db") == before
    plain_name = f"rollout-2026-01-01T00-00-00-{CODEX_SID}.jsonl"
    assert source_rows(tmp_path / "s.db") == {
        plain_name: (f"codex/{CODEX_SID}", "source_missing"),
        plain_name + ".zst": (f"codex/{CODEX_SID}", "settled"),
    }


LINES = [
    {"type": "user", "message": {"content": "hi"}},
    {"type": "assistant", "message": {"content": "héllo"}},
]
TEXT = "".join(json.dumps(x, ensure_ascii=False) + "\n" for x in LINES).encode()


@pytest.mark.parametrize(
    ("name", "compress"),
    [("s.jsonl.gz", gzip.compress), ("s.jsonl.zst", zstandard.ZstdCompressor().compress)],
)
def test_a_pointer_into_a_compressed_file_addresses_the_decompressed_text(tmp_path, name, compress):
    (tmp_path / "p").mkdir()
    (tmp_path / "p" / name).write_bytes(compress(TEXT))
    roots = {"claude_code": tmp_path}
    first_line = TEXT.split(b"\n")[0] + b"\n"

    by_line = pointer.resolve(
        pointer.format("claude_code", f"p/{name}", Lines(2, 2), "message.content"), roots
    )
    assert by_line["text"] == "héllo" and by_line["drift"] is False

    start = len(first_line)
    by_bytes = pointer.resolve(pointer.format("claude_code", f"p/{name}", Bytes(start, 9)), roots)
    assert by_bytes["text"] == TEXT[start : start + 9].decode()
    assert by_bytes["total_bytes"] == 9

    with pytest.raises(pointer.SourceMissing):
        pointer.resolve(pointer.format("claude_code", f"p/{name}", Bytes(len(TEXT) - 2, 5)), roots)

    hashed = pointer.format("claude_code", f"p/{name}", Lines(1, 1), h=pointer.content_hash(first_line))
    assert pointer.resolve(hashed, roots)["drift"] is False


def test_a_spill_of_a_gzip_session_is_found_from_its_pointer(tmp_path):
    directory = tmp_path / "proj" / "sid" / "tool-results"
    directory.mkdir(parents=True)
    (directory / "large.txt").write_bytes(b"0123456789abcdef")
    p = pointer.parse("src://claude_code/proj/sid.jsonl.gz#L1-L1/message.content.0")
    wrapper = "<persisted-output>\nOutput too large (3KB). Full output saved to: /x/large.txt\n"
    assert pointer.resolve_spill(p, wrapper, {"claude_code": tmp_path}, 4, 6)["text"] == "456789"
