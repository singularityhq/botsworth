from __future__ import annotations

import gzip
import importlib
import json
import shutil
import threading
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterator
from pathlib import Path

import pytest
from qstore_ids import TOOL_BIG
from stream_load import load_streams

from botsworth import pointer
from botsworth.http.server import make_server
from botsworth.query.views import text

api = importlib.import_module("botsworth.query")  # `botsworth.query` also names a function
FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "qstore"
TRANSCRIPT_REL = Path("claude_code") / "-u-a-bizdemo-src" / "stools.jsonl"
RESULT_LINE = 11  # line 12: the tool_result for TOOL_BIG
SOURCE_KEYS = {"freshness", "text", "total_bytes", "drift", "file", "locator", "block"}
FRESHNESS = {"last_ingest_ms", "parser_version", "price_fingerprint", "schema_version", "api_version"}


def wrapper(saved: str) -> str:
    return (
        "<persisted-output>\n"
        f"Output too large (17B). Full output saved to: {saved}\n\n"
        "Preview (first 2KB):\nalpha\nbeta\n"
    )


def put_wrapper(transcript: Path, content: str) -> None:
    lines = transcript.read_text(encoding="utf-8").splitlines(keepends=True)
    record = json.loads(lines[RESULT_LINE])
    record["message"]["content"][0]["content"] = content
    lines[RESULT_LINE] = json.dumps(record, ensure_ascii=False) + "\n"
    transcript.write_text("".join(lines), encoding="utf-8")


def q(value: str) -> str:
    return urllib.parse.quote(value, safe="")


def get(base: str, path: str) -> tuple[int, dict]:
    try:
        with urllib.request.urlopen(base + path) as response:
            raw = response.read()
            body = gzip.decompress(raw) if response.headers.get("Content-Encoding") == "gzip" else raw
            return response.status, json.loads(body)
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


@pytest.fixture
def serve() -> Iterator:
    servers = []

    def go(db: Path) -> str:
        server = make_server(port=0, db=db, ui_dir=None)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return f"http://127.0.0.1:{server.server_address[1]}"

    yield go
    for server in servers:
        server.shutdown()
        server.server_close()


@pytest.fixture
def spill_site(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, serve) -> tuple[str, str, Path, Path]:
    src_root = tmp_path / "src"
    shutil.copytree(FIXTURE / "src" / "claude_code", src_root / "claude_code")
    streams = tmp_path / "streams"
    shutil.copytree(FIXTURE / "streams", streams)
    transcript = src_root / TRANSCRIPT_REL
    put_wrapper(transcript, wrapper("/elsewhere/ignored/spill.txt"))
    spill_dir = transcript.parent / "stools" / "tool-results"
    spill_dir.mkdir(parents=True)
    spill = spill_dir / "spill.txt"
    spill.write_bytes(b"alpha\nbeta\ngamma\n")
    db = tmp_path / "botsworth.sqlite"
    monkeypatch.setenv("BOTSWORTH_TZ", "Asia/Kolkata")
    load_streams(streams=[streams], db=db)
    monkeypatch.setitem(pointer.DEFAULT_ROOTS, "claude_code", src_root / "claude_code")
    with api._conn(db) as conn:
        step = conn.execute(
            "SELECT s.* FROM steps s JOIN ops o ON o.rowid = s.op_rowid WHERE o.op_id = ?", (TOOL_BIG,)
        ).fetchone()
        src = text.src_uri(conn, step)
    return serve(db), src, transcript, spill


def test_spill_part_pages_a_file_over_http(spill_site):
    base, src, _, spill = spill_site
    status, body = get(base, f"/api/source?src={q(src)}&part=spill&offset=6&limit=5")
    assert status == 200 and set(body) == SOURCE_KEYS
    assert set(body["freshness"]) == FRESHNESS
    assert body["text"] == "beta\n"
    assert body["total_bytes"] == len(spill.read_bytes()) == 17
    assert body["file"] == str(spill)
    assert body["locator"] == "B6+5"
    assert body["block"] == "tool_result"
    whole = get(base, f"/api/source?src={q(src)}&part=spill&limit=64")[1]
    assert whole["text"] == "alpha\nbeta\ngamma\n"
    assert whole["locator"] == "B0+17"


def test_missing_spill_file_is_404_source_missing(spill_site):
    base, src, _, spill = spill_site
    spill.unlink()
    status, body = get(base, f"/api/source?src={q(src)}&part=spill")
    assert status == 404 and body["code"] == "source_missing"


def test_wrapper_without_a_saved_path_is_400(spill_site):
    base, src, transcript, _ = spill_site
    put_wrapper(transcript, "<persisted-output>\nPreview (first 2KB):\nno path here\n")
    status, body = get(base, f"/api/source?src={q(src)}&part=spill")
    assert status == 400 and body["code"] == "bad_request" and "saved-output path" in body["error"]


def test_spill_part_enforces_the_source_limit(spill_site):
    base, src, _, _ = spill_site
    status, body = get(base, f"/api/source?src={q(src)}&part=spill&limit=1048577")
    assert status == 400 and body["code"] == "bad_request" and "limit" in body["error"]


def test_structured_output_path_over_http(spill_site):
    base, src, transcript, spill = spill_site
    put_wrapper(
        transcript,
        json.dumps({"stdout": "preview", "persistedOutputPath": "/elsewhere/ignored/spill.txt"}),
    )
    status, body = get(base, f"/api/source?src={q(src)}&part=spill")
    assert status == 200 and body["text"] == "alpha\nbeta\ngamma\n"
    assert body["file"] == str(spill)
