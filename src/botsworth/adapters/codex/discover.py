"""CONTRACT: Codex corpus -> bundles, file kinds and audit (design §4.5, §6.4; D60).

GUARANTEES:
- `scan(root)` classifies every file under the Codex home's rollout trees `root/sessions/**` and
  `root/archived_sessions/` into exactly one `FileKind`, in this order: a name ending `.jsonl` or
  `.jsonl.zst` (zstd-compressed, read like its plain twin: D62)
  whose first record is a v0 rollout (no `type`/`payload`) -> V0_ROLLOUT (counted, never parsed:
  no timestamps and no token events); one whose first record is not a `session_meta` with a dict
  `payload` carrying a str `id`, or cannot be read or parsed -> UNPARSEABLE_ROLLOUT (counted); one
  whose thread id an earlier file in sorted path order already holds -> SHADOWED_ROLLOUT (counted),
  except that a plain `.jsonl` replaces a held `.jsonl.zst` copy of the thread, since the plain file
  can still be growing (D62); else ROLLOUT (a bundle file, read). Any other file under those trees ->
  UNKNOWN and is named, never opened.
  `root/session_index.jsonl` -> SESSION_INDEX (counted; `build` reads names from it, it is not a
  bundle file). The rest of the Codex home (config, credentials, sqlite state, skills, logs)
  holds no rollout and is not scanned.
- `scan(root).skipped` counts the kinds discovery recognised and deliberately did not parse;
  `scan(root).unknown` names every UNKNOWN path. ROLLOUT is not skipped: it is a bundle's file.
- `scan(root).refs` yields one `BundleRef` per root thread: bundle_id = session_id = the root
  thread id; `files` = the root's file first, then every descendant thread's file ordered by
  (spawn depth, non-fork first, creation time, path) — the ownership order of invariant 5.
  Thread id, parent = `source.subagent.thread_spawn.parent_thread_id`, depth, forked_from_id and
  timestamp come from the file's first record.
- A parent chain that loops is not resolved here: its threads become one bundle rooted at the
  smallest id, and `build` rejects it (D18).
- `discover(root)` yields `scan(root).refs`; it and `audit(root)` (the adapter) share this one
  classifier, so discovery and the ingest report cannot disagree on a file.
EXPECTS: the Codex home layout (`CODEX_HOME`, default `~/.codex`).
FAILURE BEHAVIOR: a first record that cannot be read (a corrupt `.zst` file is an `OSError`),
  parsed or is not a rollout header counts as UNPARSEABLE_ROLLOUT (reported, never fatal).
DOES NOT: parse beyond the first line; read `state_5.sqlite` (session_meta
  carries every spawn edge it lists: 159/159 on 2026-10-12).
"""

from __future__ import annotations

import json
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path
from typing import Any

from botsworth.adapters import BundleRef
from botsworth.adapters.codex import records
from botsworth.sourcefile import open_source

PROVIDER = "codex"


class FileKind(StrEnum):
    ROLLOUT = "ROLLOUT"
    V0_ROLLOUT = "V0_ROLLOUT"
    UNPARSEABLE_ROLLOUT = "UNPARSEABLE_ROLLOUT"
    SHADOWED_ROLLOUT = "SHADOWED_ROLLOUT"
    SESSION_INDEX = "SESSION_INDEX"
    UNKNOWN = "UNKNOWN"


@dataclass(slots=True)
class Thread:
    sid: str
    path: Path
    parent: str | None
    depth: int | None
    forked_from: str | None
    created: str


@dataclass(slots=True)
class Scan:
    refs: list[BundleRef] = field(default_factory=list)
    skipped: Counter[FileKind] = field(default_factory=Counter)
    unknown: list[Path] = field(default_factory=list)


def rollout_files(root: Path) -> list[Path]:
    """Every file under the two rollout trees (kind decided by name and first record)."""
    root = Path(root)
    sessions = sorted(p for p in (root / "sessions").rglob("*") if p.is_file())
    archived = sorted(p for p in (root / "archived_sessions").glob("*") if p.is_file())
    return sessions + archived


def _is_compressed_rollout(path: Path) -> bool:
    return path.name.endswith(".jsonl.zst")


def first_record(path: Path) -> dict[str, Any] | None:
    try:
        with open_source(path) as f:
            line = f.readline()
    except OSError:
        return None  # FALLBACK-OK: §9 unreadable file -> UNPARSEABLE_ROLLOUT in audit, never fatal
    try:
        rec = json.loads(line)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None  # FALLBACK-OK: design §9 malformed line -> skip, count
    return rec if isinstance(rec, dict) else None


def thread_of(meta: dict[str, Any], path: Path) -> Thread:
    src = meta.get("source")
    spawn = (src.get("subagent") or {}) if isinstance(src, dict) else {}
    spawn = spawn.get("thread_spawn") or {} if isinstance(spawn, dict) else {}
    return Thread(
        sid=meta["id"],
        path=path,
        parent=spawn.get("parent_thread_id"),
        depth=spawn.get("depth"),
        forked_from=meta.get("forked_from_id"),
        created=meta.get("timestamp") or "",
    )


def order_key(t: Thread) -> tuple:
    return (t.depth or 0, t.forked_from is not None, t.created, str(t.path))


def group(threads: dict[str, Thread]) -> dict[str, list[Thread]]:
    """root id -> threads of that bundle (root first, then ownership order)."""

    def root_of(sid: str) -> str:
        seen = [sid]
        while (p := threads[seen[-1]].parent) in threads and p != seen[-1]:
            if p in seen:  # cycle: build() rejects the bundle loudly
                return min(seen[seen.index(p) :])
            seen.append(p)
        return seen[-1]

    out: dict[str, list[Thread]] = {}
    for t in threads.values():
        out.setdefault(root_of(t.sid), []).append(t)
    for root, members in out.items():
        members.sort(key=lambda t: (t.sid != root, *order_key(t)))
    return out


def scan(root: Path) -> Scan:
    root = Path(root)
    out = Scan()
    threads: dict[str, Thread] = {}
    if (root / "session_index.jsonl").is_file():
        out.skipped[FileKind.SESSION_INDEX] += 1
    for path in rollout_files(root):
        if path.suffix != ".jsonl" and not _is_compressed_rollout(path):
            out.unknown.append(path)
            continue
        rec = first_record(path)
        if rec is None:
            out.skipped[FileKind.UNPARSEABLE_ROLLOUT] += 1
            continue
        if rec.get("type") != "session_meta":
            if records.generation(rec) == "v0":
                out.skipped[FileKind.V0_ROLLOUT] += 1
            else:
                out.skipped[FileKind.UNPARSEABLE_ROLLOUT] += 1
            continue
        payload = rec.get("payload")
        if not isinstance(payload, dict) or not isinstance(payload.get("id"), str):
            out.skipped[FileKind.UNPARSEABLE_ROLLOUT] += 1
            continue
        t = thread_of(payload, path)
        held = threads.get(t.sid)
        if held is not None:
            # the plain file wins over a compressed copy: it can still be growing (D62)
            if _is_compressed_rollout(held.path) and not _is_compressed_rollout(path):
                threads[t.sid] = t
            out.skipped[FileKind.SHADOWED_ROLLOUT] += 1
            continue
        threads[t.sid] = t
    for root_id, members in sorted(group(threads).items()):
        out.refs.append(
            BundleRef(
                provider=PROVIDER,
                bundle_id=root_id,
                session_id=root_id,
                files=tuple(t.path for t in members),
            )
        )
    return out


def discover(root: Path) -> Iterator[BundleRef]:
    yield from scan(root).refs
