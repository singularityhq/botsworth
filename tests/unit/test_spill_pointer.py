from __future__ import annotations

import json
from pathlib import Path

import pytest

from botsworth import pointer
from botsworth.pointer import PointerError, SourceMissing


def wrapper(path: str) -> str:
    return (
        "<persisted-output>\n"
        f"Output too large (3KB). Full output saved to: {path}\n\n"
        "Preview (first 2KB):\nignored preview\n"
    )


def spill_root(tmp_path: Path, relpath: str = "proj/sid.jsonl") -> tuple[dict[str, Path], Path]:
    root = tmp_path / "root"
    directory = root / "proj" / "sid" / "tool-results"
    directory.mkdir(parents=True)
    return {"claude_code": root}, directory


def test_resolve_spill_pages_a_file_and_locates_a_subagent_session(tmp_path):
    roots, directory = spill_root(tmp_path)
    (directory / "large.txt").write_bytes(b"0123456789abcdef")
    p = pointer.parse("src://claude_code/proj/sid/subagents/agent.jsonl#L1-L1/message.content.0")
    out = pointer.resolve_spill(p, wrapper("/elsewhere/ignored/large.txt"), roots, 4, 6)
    assert out["text"] == "456789"
    assert out["total_bytes"] == 16
    assert out["file"] == str(directory / "large.txt")
    assert out["locator"] == "B4+6"


@pytest.mark.parametrize("saved", ["../../outside/spill.txt", "/tmp/outside/spill.txt", "sub/dir/spill.txt"])
def test_resolve_spill_uses_only_the_wrapper_basename(tmp_path, saved):
    roots, directory = spill_root(tmp_path)
    (directory / "spill.txt").write_text("local file", encoding="utf-8")
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "spill.txt").write_text("outside file", encoding="utf-8")
    p = pointer.parse("src://claude_code/proj/sid.jsonl#L1-L1/message.content.0")
    out = pointer.resolve_spill(p, wrapper(saved), roots)
    assert out["text"] == "local file"


@pytest.mark.parametrize("saved", ["../..", "/tmp/.hidden", "/tmp/a b.txt", "/tmp/bad;name"])
def test_resolve_spill_rejects_an_unsafe_basename(tmp_path, saved):
    roots, _ = spill_root(tmp_path)
    p = pointer.parse("src://claude_code/proj/sid.jsonl#L1-L1/message.content.0")
    with pytest.raises(PointerError):
        pointer.resolve_spill(p, wrapper(saved), roots)


def test_resolve_spill_rejects_a_symlink_outside_the_session(tmp_path):
    roots, directory = spill_root(tmp_path)
    outside = tmp_path / "outside"
    outside.mkdir()
    target = outside / "spill.txt"
    target.write_text("outside file", encoding="utf-8")
    (directory / "spill.txt").symlink_to(target)
    p = pointer.parse("src://claude_code/proj/sid.jsonl#L1-L1/message.content.0")
    with pytest.raises(PointerError):
        pointer.resolve_spill(p, wrapper(str(target)), roots)


def test_resolve_spill_missing_file_raises_source_missing(tmp_path):
    roots, _ = spill_root(tmp_path)
    p = pointer.parse("src://claude_code/proj/sid.jsonl#L1-L1/message.content.0")
    with pytest.raises(SourceMissing):
        pointer.resolve_spill(p, wrapper("/elsewhere/gone.txt"), roots)


@pytest.mark.parametrize(
    "text_", ["not a wrapper", "<persisted-output>\nPreview (first 2KB):\nno path here\n"]
)
def test_resolve_spill_rejects_a_wrapper_without_a_saved_path(tmp_path, text_):
    roots, _ = spill_root(tmp_path)
    p = pointer.parse("src://claude_code/proj/sid.jsonl#L1-L1/message.content.0")
    with pytest.raises(PointerError):
        pointer.resolve_spill(p, text_, roots)


def test_resolve_spill_rejects_a_non_claude_pointer(tmp_path):
    roots, _ = spill_root(tmp_path)
    p = pointer.parse("src://codex/proj/sid.jsonl#L1-L1/payload.output")
    with pytest.raises(PointerError):
        pointer.resolve_spill(p, wrapper("/elsewhere/spill.txt"), roots)


def test_resolve_spill_rejects_traversal_in_the_pointer_relpath(tmp_path):
    roots, _ = spill_root(tmp_path)
    p = pointer.parse("src://claude_code/proj/../sid.jsonl#L1-L1/message.content.0")
    with pytest.raises(PointerError):
        pointer.resolve_spill(p, wrapper("/elsewhere/spill.txt"), roots)


def test_resolve_spill_bounds_a_large_read(tmp_path):
    roots, directory = spill_root(tmp_path)
    (directory / "big.txt").write_bytes(b"x" * 3_000_000)
    p = pointer.parse("src://claude_code/proj/sid.jsonl#L1-L1/message.content.0")
    out = pointer.resolve_spill(p, wrapper("/elsewhere/big.txt"), roots, 0, 1024)
    assert len(out["text"]) <= 1024
    assert out["total_bytes"] == 3_000_000


def test_resolve_spill_consecutive_chunks_join_exact_text(tmp_path):
    roots, directory = spill_root(tmp_path)
    # Each 7-byte read stops one byte inside é or 漢, alternating the 3- and 2-byte cases.
    chunks = ("abcé漢", "abc漢é", "abcé漢", "abc漢é")
    full = "".join(chunks)
    data = full.encode("utf-8")
    (directory / "multi.txt").write_bytes(data)
    p = pointer.parse("src://claude_code/proj/sid.jsonl#L1-L1/message.content.0")
    texts: list[str] = []
    consumed: list[int] = []
    offset = 0
    while True:
        out = pointer.resolve_spill(p, wrapper("/elsewhere/multi.txt"), roots, offset, 7)
        assert out["locator"].startswith(f"B{offset}+")
        length = int(out["locator"].split("+", 1)[1])
        texts.append(out["text"])
        consumed.append(length)
        if length == 0:
            break
        offset += length
    assert consumed == [8, 8, 8, 8, 0]
    assert "".join(texts) == full
    assert sum(consumed) == len(data) == out["total_bytes"]


def test_resolve_spill_treats_end_of_file_as_a_boundary(tmp_path):
    roots, directory = spill_root(tmp_path)
    (directory / "multi.txt").write_bytes("abcé漢é".encode())
    p = pointer.parse("src://claude_code/proj/sid.jsonl#L1-L1/message.content.0")
    out = pointer.resolve_spill(p, wrapper("/elsewhere/multi.txt"), roots, 8, 7)
    assert out["text"] == "é"
    assert out["locator"] == "B8+2"


def test_resolve_spill_accepts_structured_persisted_output_path(tmp_path):
    roots, directory = spill_root(tmp_path)
    (directory / "spill.txt").write_text("structured", encoding="utf-8")
    p = pointer.parse("src://claude_code/proj/sid.jsonl#L1-L1/message.content.0")
    output = json.dumps(
        {
            "stdout": "preview",
            "stderr": "",
            "persistedOutputPath": "/elsewhere/ignored/spill.txt",
            "persistedOutputSize": 10,
        }
    )
    out = pointer.resolve_spill(p, output, roots)
    assert out["text"] == "structured"
    assert out["total_bytes"] == 10
    assert out["file"] == str(directory / "spill.txt")


@pytest.mark.parametrize(
    "output",
    [
        json.dumps({"stdout": "no path"}),
        json.dumps(["/elsewhere/spill.txt"]),
        json.dumps({"persistedOutputPath": 17}),
        "not JSON",
    ],
)
def test_resolve_spill_rejects_output_without_a_string_saved_path(tmp_path, output):
    roots, _ = spill_root(tmp_path)
    p = pointer.parse("src://claude_code/proj/sid.jsonl#L1-L1/message.content.0")
    with pytest.raises(PointerError, match="not a persisted-output wrapper"):
        pointer.resolve_spill(p, output, roots)


def test_resolve_spill_rejects_unsafe_basename_in_structured_path(tmp_path):
    roots, _ = spill_root(tmp_path)
    p = pointer.parse("src://claude_code/proj/sid.jsonl#L1-L1/message.content.0")
    output = json.dumps({"persistedOutputPath": "/elsewhere/../.hidden"})
    with pytest.raises(PointerError, match="unsafe spill basename"):
        pointer.resolve_spill(p, output, roots)
