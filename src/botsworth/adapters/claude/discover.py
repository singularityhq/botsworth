"""CONTRACT: Claude Code bundle discovery, file kinds and layout (design §4.2, §6.4; D60).

GUARANTEES:
- `scan(root)` classifies every file below `root` into exactly one `FileKind` by its
  project-root-relative path, in this order: a path below `<proj>/<sid>/tool-results/` -> TOOL_RESULT_SPILL
  (counted, D39); a path below `<proj>/<sid>/workflows/` or `<proj>/<sid>/subagents/workflows/`
  -> WORKFLOW_SIDECAR (counted); a file directly in `<proj>/<sid>/subagents/` -> AGENT_META
  (`agent-<id>.meta.json`), SUBAGENT (`agent-<id>.jsonl` or `agent-<id>.jsonl.gz`, a bundle file),
  FORKED_SKILL_SIDECAR (`agent-<id>.forked-skill*.json`, counted), else UNKNOWN;
  a file directly in `<proj>/<sid>/` (three parts) -> TITLE_SIDECAR (`custom-title.json`,
  counted), CCR_TIP (`ccr-tip.json`, counted), CLASSIFIER_LOG (`auto-mode-classifier-error.txt`,
  counted), else UNKNOWN; a file directly in `<proj>/` (two parts) -> MAIN (`<sid>.jsonl` or
  `<sid>.jsonl.gz`), PROJECT_SIDECAR (`bridge-pointer.json`, `.session-aliases`; counted), else
  UNKNOWN; any other path -> UNKNOWN. A kind no rule places is UNKNOWN and is never opened.
- A gzip transcript is read like its plain twin (same session id, same agent id; D62). When both
  `<name>.jsonl` and `<name>.jsonl.gz` exist, the plain file is the bundle's file (it can still be
  growing) and the gzip copy is counted SHADOWED_TRANSCRIPT.
- `scan(root).skipped` counts the kinds discovery recognised and deliberately did not parse;
  `scan(root).unknown` names every UNKNOWN path. MAIN, SUBAGENT and AGENT_META are not skipped:
  they are the bundle's files and its meta sidecars. An AGENT_META with no `agent-<id>.jsonl`
  beside it (nothing reads it, and `build` is never handed its folder) is counted
  ORPHAN_AGENT_META; one with a transcript beside it (plain or gzip) stays uncounted, since it is that
  transcript's meta.
- `Scan.refs` yields one `BundleRef` per session, ordered by (project folder, session id):
  `bundle_id = session_id` = the main transcript stem `<sid>.jsonl`, or the name of a `<sid>`
  directory that holds `subagents/agent-*.jsonl[.gz]` (subagents-only sessions). `files` = the main
  transcript (when present) followed by `<sid>/subagents/agent-*.jsonl`, sorted. A session with
  no transcript file at all is not yielded.
- `discover(root)` yields `scan(root).refs`; it and `audit(root)` (the adapter) share this one
  classifier, so discovery and the ingest report cannot disagree on a file.
- `layout(ref)` recovers (root, project folder, main path or None, agent paths) from the file
  paths alone, so `build` needs no other state.
EXPECTS: the Claude projects layout `<root>/<folder>/<sid>.jsonl[.gz]`,
  `<root>/<folder>/<sid>/subagents/agent-<id>.jsonl[.gz]` and its `.meta.json`.
FAILURE BEHAVIOR: a ref whose files do not follow the layout -> ValueError.
DOES NOT: read transcript contents (a meta sidecar is read by `build`, not here); decide the
  ingest window.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path

from botsworth.adapters import BundleRef
from botsworth.sourcefile import plain_name

PROVIDER = "claude_code"


class FileKind(StrEnum):
    MAIN = "MAIN"
    SUBAGENT = "SUBAGENT"
    AGENT_META = "AGENT_META"
    ORPHAN_AGENT_META = "ORPHAN_AGENT_META"
    SHADOWED_TRANSCRIPT = "SHADOWED_TRANSCRIPT"
    TOOL_RESULT_SPILL = "TOOL_RESULT_SPILL"
    TITLE_SIDECAR = "TITLE_SIDECAR"
    WORKFLOW_SIDECAR = "WORKFLOW_SIDECAR"
    FORKED_SKILL_SIDECAR = "FORKED_SKILL_SIDECAR"
    PROJECT_SIDECAR = "PROJECT_SIDECAR"
    CLASSIFIER_LOG = "CLASSIFIER_LOG"
    CCR_TIP = "CCR_TIP"
    UNKNOWN = "UNKNOWN"


SIDECAR_NAMES = {
    "custom-title.json": FileKind.TITLE_SIDECAR,
    "ccr-tip.json": FileKind.CCR_TIP,
    "auto-mode-classifier-error.txt": FileKind.CLASSIFIER_LOG,
}
PROJECT_SIDECAR_NAMES = frozenset({"bridge-pointer.json", ".session-aliases"})


@dataclass(slots=True)
class Scan:
    refs: list[BundleRef] = field(default_factory=list)
    skipped: Counter[FileKind] = field(default_factory=Counter)
    unknown: list[Path] = field(default_factory=list)


def _is_transcript(name: str) -> bool:
    return name.endswith((".jsonl", ".jsonl.gz"))


def _classify(parts: tuple[str, ...]) -> FileKind:
    """One fixed order over the root-relative path parts (see the CONTRACT)."""
    name = parts[-1]
    if len(parts) >= 4 and parts[2] == "tool-results":
        return FileKind.TOOL_RESULT_SPILL
    if len(parts) >= 4 and (parts[2] == "workflows" or (parts[2] == "subagents" and parts[3] == "workflows")):
        return FileKind.WORKFLOW_SIDECAR
    if len(parts) == 4 and parts[2] == "subagents":
        if not name.startswith("agent-"):
            return FileKind.UNKNOWN
        if name.endswith(".meta.json"):
            return FileKind.AGENT_META
        if _is_transcript(name):
            return FileKind.SUBAGENT
        if ".forked-skill" in name and name.endswith(".json"):
            return FileKind.FORKED_SKILL_SIDECAR
        return FileKind.UNKNOWN
    if len(parts) == 3:
        # FALLBACK-OK: decisions.md D60 — an unlisted three-part file is UNKNOWN, reported, never opened
        return SIDECAR_NAMES.get(name, FileKind.UNKNOWN)
    if len(parts) == 2:
        if _is_transcript(name):
            return FileKind.MAIN
        if name in PROJECT_SIDECAR_NAMES:
            return FileKind.PROJECT_SIDECAR
        return FileKind.UNKNOWN
    return FileKind.UNKNOWN


def _transcript_stem(path: Path) -> str:
    return plain_name(path.name).removesuffix(".jsonl")


def _place(held: dict, key: tuple, path: Path, out: Scan) -> None:
    """Keep one transcript file per `key`: the plain file over its gzip copy (D62).
    Paths arrive sorted, so `x.jsonl` always comes before `x.jsonl.gz`."""
    if key not in held:
        held[key] = path
        return
    assert path.suffix == ".gz" and held[key].suffix == ".jsonl", f"{path} duplicates {held[key]}"
    out.skipped[FileKind.SHADOWED_TRANSCRIPT] += 1


def scan(root: Path) -> Scan:
    root = Path(root)
    out = Scan()
    mains: dict[tuple[str, str], Path] = {}
    agent_files: dict[tuple[str, str, str], Path] = {}
    metas: list[Path] = []
    for path in sorted(p for p in root.rglob("*") if p.is_file()):
        parts = path.relative_to(root).parts
        kind = _classify(parts)
        if kind is FileKind.MAIN:
            _place(mains, (parts[0], _transcript_stem(path)), path, out)
        elif kind is FileKind.SUBAGENT:
            _place(agent_files, (parts[0], parts[1], _transcript_stem(path)), path, out)
        elif kind is FileKind.AGENT_META:
            metas.append(path)
        elif kind is FileKind.UNKNOWN:
            out.unknown.append(path)
        else:
            out.skipped[kind] += 1
    agents: dict[tuple[str, str], list[Path]] = {}
    for (folder, sid, _), path in agent_files.items():
        agents.setdefault((folder, sid), []).append(path)
    for meta in metas:
        rel = meta.relative_to(root).parts
        if (rel[0], rel[1], meta.name.removesuffix(".meta.json")) in agent_files:
            continue  # a bundle file's meta, read by `build` beside its agent transcript
        out.skipped[FileKind.ORPHAN_AGENT_META] += 1
    for key in sorted(set(mains) | set(agents)):
        sid = key[1]
        # A session may hold only its main transcript, with no agent files
        files = ([mains[key]] if key in mains else []) + sorted(agents.get(key, ()))
        out.refs.append(BundleRef(PROVIDER, sid, sid, tuple(files)))
    return out


def discover(root: Path) -> Iterator[BundleRef]:
    yield from scan(root).refs


@dataclass(frozen=True, slots=True)
class Layout:
    root: Path
    folder: Path
    main: Path | None
    agents: list[Path]


def layout(ref: BundleRef) -> Layout:
    main = next((p for p in ref.files if p.parent.name != "subagents"), None)
    agents = [p for p in ref.files if p.parent.name == "subagents"]
    folder = main.parent if main is not None else agents[0].parents[2]
    if main is not None and _transcript_stem(main) != ref.session_id:
        raise ValueError(f"main transcript {main} does not match session {ref.session_id}")
    if any(p.parents[1].name != ref.session_id or p.parents[2] != folder for p in agents):
        raise ValueError(f"agent transcripts outside {folder}/{ref.session_id}/subagents")
    return Layout(folder.parent, folder, main, agents)
