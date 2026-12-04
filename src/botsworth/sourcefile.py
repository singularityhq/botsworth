"""CONTRACT: reading a provider source file, plain or compressed (D62).

GUARANTEES:
- `open_source(path)` returns a binary file object over the DECOMPRESSED bytes of `path`, chosen by
  suffix: `.gz` -> gzip, `.zst` -> zstandard, anything else -> the file as is. Iterating it yields
  lines, so every line number and byte offset it shows is an offset into the decompressed text.
- `read_source(path)` returns those bytes whole.
- `plain_name(name)` is `name` without a trailing `.gz` or `.zst`: a compressed transcript has the
  same name as its plain twin plus the suffix.
- `COMPRESSED_SUFFIXES` is the one list of suffixes.
EXPECTS: a compressed file holds the same JSONL its plain twin would.
FAILURE BEHAVIOR: a missing file raises `FileNotFoundError`; a corrupt `.zst` file raises `OSError`
  at open (it is decompressed whole there), so callers that treat an unreadable file as `OSError` cover
  it; a corrupt or truncated `.gz` raises `gzip.BadGzipFile` (an `OSError`) or `EOFError` while it is read.
DOES NOT: decide which of two copies of a session is read; hash or stat files (identity of a
  file is its raw bytes, taken by the callers).
"""

from __future__ import annotations

import gzip
import io
from pathlib import Path
from typing import BinaryIO

import zstandard

COMPRESSED_SUFFIXES = (".gz", ".zst")


def plain_name(name: str) -> str:
    return name.removesuffix(".gz") if name.endswith(".gz") else name.removesuffix(".zst")


def open_source(path: Path) -> BinaryIO:
    if path.suffix == ".gz":
        return gzip.open(path, "rb")
    if path.suffix == ".zst":
        with path.open("rb") as raw:
            try:
                return io.BytesIO(
                    zstandard.ZstdDecompressor().stream_reader(raw, read_across_frames=True).read()
                )
            except zstandard.ZstdError as exc:
                raise OSError(f"{path}: corrupt zstd stream: {exc}") from exc
    return path.open("rb")


def read_source(path: Path) -> bytes:
    with open_source(path) as f:
        return f.read()
