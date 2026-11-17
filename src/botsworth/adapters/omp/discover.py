"""CONTRACT: find omp bundles under the sessions root by file kind (T1152 design A2).

GUARANTEES:
- `scan(root)` classifies every file below `root` into exactly one `FileKind`,
  in this order: a name not ending `.jsonl` -> NOT_TRANSCRIPT (counted, never
  opened); `.jsonl` whose record 0 or 1 is a `session` record (at most two
  records are read; a record needs a str `id`) -> MAIN at `<proj>/<name>.jsonl`,
  CHILD below a session dir when the header has `parentSession`, else
  CHILD_LEGACY; `.jsonl` with no such header, named `changes.jsonl` directly in
  a session dir, record 0 `type` in {call, change, commit} -> JOURNAL (counted);
  a `.jsonl` whose `open` raises `OSError` (for example permission denied)
  -> UNREADABLE, named with its error; any other `.jsonl` -> UNKNOWN. A header-bearing `.jsonl` at
  neither position, and a CHILD/CHILD_LEGACY whose layout owner `<dir>.jsonl` is not a member of
  its bundle, are UNKNOWN.
- One `BundleRef` per MAIN: `bundle_id` = `session_id` = the header `id`;
  `files` = MAIN first, then every CHILD/CHILD_LEGACY reached through layout
  owners (`<dir>/<child>.jsonl` is owned by `<dir>.jsonl`) sorted by path.
  JOURNAL, NOT_TRANSCRIPT, UNREADABLE and UNKNOWN files are not members: an unreadable file's
  header cannot be read, so whether it is a child, a journal or an artifact is unknown, and a guess
  could skip a whole session for an unreadable journal (D59's unreadable-unit rule covers a member
  file that cannot be read later in the run, in the pipeline).
- `Scan.skipped` counts NOT_TRANSCRIPT and JOURNAL; `Scan.unknown` names every
  UNKNOWN path (never parsed, never fatal); `Scan.unreadable` names every UNREADABLE path with its
  error (`<exception class>: <message>`). Refs are ordered by (header timestamp, path).
EXPECTS: `root` is omp's sessions directory (`pointer.DEFAULT_ROOTS["omp"]`).
FAILURE BEHAVIOR: none for file content; a file is classified, never rejected. An unreadable `.jsonl`
  is UNREADABLE, not UNKNOWN: "cannot open" is an environment fault, "unrecognised" a code gap, and
  discovery reports each in its own place (T1152 design A2, D59); the run continues and exits 0. A
  header without a `timestamp` sorts first (as before).
DOES NOT: parse records beyond the first two; link children to causes; judge
  `parentSession` against the layout (stage 2, `tree.py`).
"""

from __future__ import annotations

import json
from collections import Counter
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path

from botsworth.adapters import BundleRef
from botsworth.adapters.omp.records import iso_ms

JOURNAL_NAME = "changes.jsonl"
JOURNAL_TYPES = frozenset({"call", "change", "commit"})
PROBE_RECORDS = 2


class FileKind(StrEnum):
    MAIN = "MAIN"
    CHILD = "CHILD"
    CHILD_LEGACY = "CHILD_LEGACY"
    JOURNAL = "JOURNAL"
    NOT_TRANSCRIPT = "NOT_TRANSCRIPT"
    UNREADABLE = "UNREADABLE"
    UNKNOWN = "UNKNOWN"


@dataclass(slots=True)
class Scan:
    refs: list[BundleRef] = field(default_factory=list)
    skipped: Counter[FileKind] = field(default_factory=Counter)
    unknown: list[Path] = field(default_factory=list)
    unreadable: list[tuple[Path, str]] = field(default_factory=list)


def _probe(path: Path) -> list[dict]:
    """Record 0 and 1 of the file (dict records only), reading no further."""
    out: list[dict] = []
    with path.open(encoding="utf-8", errors="replace") as fh:
        for line in fh:
            try:
                r = json.loads(line)
            except json.JSONDecodeError:
                # FALLBACK-OK: T1152 design A2 — a non-record line is not a header
                # (real files have none in record 0 or 1)
                continue
            if isinstance(r, dict):
                out.append(r)
                if len(out) == PROBE_RECORDS:
                    break
    return out


def _header(records: list[dict]) -> dict | None:
    for r in records:
        if r.get("type") == "session" and isinstance(r.get("id"), str):
            return r
    return None


def _classify(path: Path, root: Path) -> tuple[FileKind, dict | None, str | None]:
    if not path.name.endswith(".jsonl"):
        return FileKind.NOT_TRANSCRIPT, None, None
    try:
        records = _probe(path)
    except OSError as exc:
        # FALLBACK-OK: T1152 design A2, D59 — cannot open: reported as unreadable, never dropped or fatal
        return FileKind.UNREADABLE, None, f"{type(exc).__name__}: {exc}"
    header = _header(records)
    depth = len(path.relative_to(root).parts)
    if header is not None:
        if depth == 2:
            return FileKind.MAIN, header, None
        if depth > 2:
            kind = FileKind.CHILD if header.get("parentSession") else FileKind.CHILD_LEGACY
            return kind, header, None
        return FileKind.UNKNOWN, None, None  # header-bearing file outside the layout (design A2 rule 4, D4)
    if depth == 3 and path.name == JOURNAL_NAME and records and records[0].get("type") in JOURNAL_TYPES:
        return FileKind.JOURNAL, None, None
    return FileKind.UNKNOWN, None, None


def scan(root: Path) -> Scan:
    root = Path(root)
    out = Scan()
    kinds: dict[Path, FileKind] = {}
    headers: dict[Path, dict] = {}
    children: dict[Path, list[Path]] = {}
    for path in sorted(p for p in root.rglob("*") if p.is_file()):
        kind, header, error = _classify(path, root)
        kinds[path] = kind
        if header is not None:
            headers[path] = header
        if kind is FileKind.UNREADABLE:
            assert error is not None, path
            out.unreadable.append((path, error))
        elif kind in (FileKind.NOT_TRANSCRIPT, FileKind.JOURNAL):
            out.skipped[kind] += 1
        elif kind in (FileKind.CHILD, FileKind.CHILD_LEGACY):
            children.setdefault(path.parent, []).append(path)

    members: set[Path] = set()
    found: list[tuple[tuple[int, str], BundleRef]] = []
    for main in sorted(p for p, k in kinds.items() if k is FileKind.MAIN):
        header = headers[main]
        bundle = [main]
        frontier = [main]
        while frontier:
            nxt = []
            for owner in frontier:
                for child in children.get(owner.with_suffix(""), ()):
                    bundle.append(child)
                    members.add(child)
                    nxt.append(child)
            frontier = nxt
        files = (main, *sorted(bundle[1:]))
        ref = BundleRef(provider="omp", bundle_id=header["id"], session_id=header["id"], files=files)
        ts = iso_ms(header.get("timestamp")) or 0
        # FALLBACK-OK: T1152 design A2 — order as before; a header without timestamp sorts first
        found.append(((ts, str(main)), ref))

    for path in sorted(kinds):
        orphan = kinds[path] in (FileKind.CHILD, FileKind.CHILD_LEGACY) and path not in members
        if kinds[path] is FileKind.UNKNOWN or orphan:
            out.unknown.append(path)
    out.refs = [ref for _, ref in sorted(found, key=lambda x: x[0])]
    return out


def discover(root: Path):
    yield from scan(root).refs
