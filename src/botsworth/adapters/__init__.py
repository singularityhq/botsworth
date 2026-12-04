"""CONTRACT: the adapter protocol and registry (design §6.4, build-plan §3 adapters).

GUARANTEES:
- `Adapter` is the protocol every provider adapter implements: `provider`,
  `scan(root)` -> `Scan`, `discover(root)` -> `BundleRef`s, `audit(root)` -> `Audit`, `build(ref, pricer)` ->
  `Bundle` (pure: files in, canonical records out). `scan(root)` is discovery's one pass over the root:
  `refs` are the bundles it found and `audit` is its own account of the files it saw and did not parse:
  `skipped` (kind name -> count), `unknown` (root-relative posix paths discovery could not classify), and
  `unreadable` (`{path, error}` of each file discovery could not open: `path` root-relative posix, `error`
  the exception class and message; such a file is no bundle member, so no unit is skipped for it).
  It scans the whole root, independent of any ingest window. An adapter whose discovery has no file kinds
  returns an empty `Audit`.
- `discover(root)` is `scan(root).refs` and `audit(root)` is `scan(root).audit`: both are thin wrappers, so
  a caller that needs the bundles and the audit of one run calls `scan` once (the files are read once and a
  file cannot change between two scans).
- `get(provider)` returns the adapter object `ADAPTER` from
  `botsworth.adapters.<package>.adapter` (`PACKAGES` maps provider -> package).
- `session_start_ms(ref)` is the first top-level `timestamp` (ISO string or epoch ms) among the first
  `PEEK_LINES` lines of `ref.files[0]`, the bundle's main file in all three adapters; None when there is
  none. The pipeline sorts bundles by it before building (D23: the main file's first timestamped line). It
  reads no more than those lines and builds nothing.
- `BundleRejected(op_ids)` is the one rejection error (cycle after the §4.5
  rule, depth > 32, D18).
EXPECTS: each provider package defines a module-level `ADAPTER` in `adapter.py`.
FAILURE BEHAVIOR: unknown provider -> KeyError.
DOES NOT: parse files; rollups; ownership; storage.
"""

from __future__ import annotations

import importlib
import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Protocol

from botsworth.model import Bundle
from botsworth.pricing import Pricer
from botsworth.sourcefile import open_source

PACKAGES: dict[str, str] = {"claude_code": "claude", "codex": "codex", "omp": "omp"}


@dataclass(frozen=True, slots=True)
class BundleRef:
    """One discovered bundle: the files that make up one session."""

    provider: str
    bundle_id: str
    session_id: str
    files: tuple[Path, ...]


@dataclass(frozen=True, slots=True)
class Audit:
    """What discovery saw but did not parse (see the CONTRACT)."""

    skipped: dict[str, int]
    unknown: tuple[str, ...]
    unreadable: tuple[dict[str, str], ...]


@dataclass(frozen=True, slots=True)
class Scan:
    """One adapter's discovery result: the bundles it found and its account of the files it did not parse."""

    refs: list[BundleRef]
    audit: Audit


def audit_of(
    root: Path,
    skipped: Mapping[str, int],
    unknown: Iterable[Path],
    unreadable: Iterable[tuple[Path, str]],
) -> Audit:
    """The `Audit` of a provider's own `scan` (see the CONTRACT); `unreadable` is (path, error) pairs."""
    root = Path(root)
    return Audit(
        {str(kind): count for kind, count in skipped.items()},
        tuple(path.relative_to(root).as_posix() for path in unknown),
        tuple({"path": path.relative_to(root).as_posix(), "error": error} for path, error in unreadable),
    )


PEEK_LINES = 200


def session_start_ms(ref: BundleRef) -> int | None:
    """Cheap bundle start: first top-level `timestamp` of the main file (see the CONTRACT)."""
    try:
        with open_source(ref.files[0]) as f:
            for _, line in zip(range(PEEK_LINES), f, strict=False):
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue  # FALLBACK-OK: D23 no usable timestamp on a line: skip it
                ts = rec.get("timestamp") if isinstance(rec, dict) else None
                if isinstance(ts, (int, float)) and not isinstance(ts, bool):
                    return int(ts)
                if isinstance(ts, str):
                    try:
                        return int(datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp() * 1000)
                    except ValueError:
                        continue  # FALLBACK-OK: D23 as above
    except OSError:
        return (
            None  # FALLBACK-OK: T11 contract — a vanished file is handled by the pipeline as source_missing
        )
    return None  # FALLBACK-OK: design §4.6 time missing


class BundleRejected(ValueError):
    def __init__(self, reason: str, op_ids: Iterable[str]):
        self.op_ids = list(op_ids)
        super().__init__(f"{reason}: {self.op_ids[:5]}")


class Adapter(Protocol):
    provider: str

    def scan(self, root: Path) -> Scan: ...

    def discover(self, root: Path) -> Iterable[BundleRef]: ...

    def audit(self, root: Path) -> Audit: ...

    def build(self, ref: BundleRef, pricer: Pricer) -> Bundle: ...


def get(provider: str) -> Adapter:
    module = importlib.import_module(f"botsworth.adapters.{PACKAGES[provider]}.adapter")
    return module.ADAPTER
