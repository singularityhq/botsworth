"""CONTRACT: Claude Code bundle discovery, file kinds and layout (design §4.2, §6.4; T1152 A4).

GUARANTEES:
- `scan(root)` classifies every file below `root` into exactly one `FileKind` by its
  project-root-relative path, in this order: a name ending `.jsonl.gz` -> ARCHIVED_TRANSCRIPT
  (counted, never opened); a path below `<proj>/<sid>/tool-results/` -> TOOL_RESULT_SPILL
  (counted, D39); a path below `<proj>/<sid>/workflows/` or `<proj>/<sid>/subagents/workflows/`
  -> WORKFLOW_SIDECAR (counted); a file directly in `<proj>/<sid>/subagents/` -> AGENT_META
  (`agent-<id>.meta.json`), SUBAGENT (`agent-<id>.jsonl`, a bundle file), FORKED_SKILL_SIDECAR
  (`agent-<id>.forked-skill*.json`, counted), else UNKNOWN;
  a file directly in `<proj>/<sid>/` (three parts) -> TITLE_SIDECAR (`custom-title.json`,
  counted), CCR_TIP (`ccr-tip.json`, counted), CLASSIFIER_LOG (`auto-mode-classifier-error.txt`,
  counted), else UNKNOWN; a file directly in `<proj>/` (two parts) -> MAIN (`<sid>.jsonl`),
  PROJECT_SIDECAR (`bridge-pointer.json`, `.session-aliases`; counted), else UNKNOWN; any other
  path -> UNKNOWN. A kind no rule places is UNKNOWN and is never opened.
- `scan(root).skipped` counts the kinds discovery recognised and deliberately did not parse;
  `scan(root).unknown` names every UNKNOWN path. MAIN, SUBAGENT and AGENT_META are not skipped:
  they are the bundle's files and its meta sidecars. An AGENT_META with no `agent-<id>.jsonl`
  beside it (nothing reads it, and `build` is never handed its folder) is counted
  ORPHAN_AGENT_META; one with a sibling stays uncounted, since it is that transcript's meta.
- `Scan.refs` yields one `BundleRef` per session, ordered by (project folder, session id):
  `bundle_id = session_id` = the main transcript stem `<sid>.jsonl`, or the name of a `<sid>`
  directory that holds `subagents/agent-*.jsonl` (subagents-only sessions). `files` = the main
  transcript (when present) followed by `<sid>/subagents/agent-*.jsonl`, sorted. A session with
  no transcript file at all is not yielded.
- `discover(root)` yields `scan(root).refs`; it and `audit(root)` (the adapter) share this one
  classifier, so discovery and the ingest report cannot disagree on a file.
- `layout(ref)` recovers (root, project folder, main path or None, agent paths) from the file
  paths alone, so `build` needs no other state.
EXPECTS: the Claude projects layout `<root>/<folder>/<sid>.jsonl`,
  `<root>/<folder>/<sid>/subagents/agent-<id>.jsonl` and its `.meta.json`.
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

PROVIDER = "claude_code"


class FileKind(StrEnum):
    MAIN = "MAIN"
    SUBAGENT = "SUBAGENT"
    AGENT_META = "AGENT_META"
    ORPHAN_AGENT_META = "ORPHAN_AGENT_META"
    ARCHIVED_TRANSCRIPT = "ARCHIVED_TRANSCRIPT"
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


def _classify(parts: tuple[str, ...]) -> FileKind:
    """One fixed order over the root-relative path parts (see the CONTRACT)."""
    name = parts[-1]
    if name.endswith(".jsonl.gz"):
        return FileKind.ARCHIVED_TRANSCRIPT
    if len(parts) >= 4 and parts[2] == "tool-results":
        return FileKind.TOOL_RESULT_SPILL
    if len(parts) >= 4 and (parts[2] == "workflows" or (parts[2] == "subagents" and parts[3] == "workflows")):
        return FileKind.WORKFLOW_SIDECAR
    if len(parts) == 4 and parts[2] == "subagents":
        if not name.startswith("agent-"):
            return FileKind.UNKNOWN
        if name.endswith(".meta.json"):
            return FileKind.AGENT_META
        if name.endswith(".jsonl"):
            return FileKind.SUBAGENT
        if ".forked-skill" in name and name.endswith(".json"):
            return FileKind.FORKED_SKILL_SIDECAR
        return FileKind.UNKNOWN
    if len(parts) == 3:
        # FALLBACK-OK: decisions.md D60 — an unlisted three-part file is UNKNOWN, reported, never opened
        return SIDECAR_NAMES.get(name, FileKind.UNKNOWN)
    if len(parts) == 2:
        if name.endswith(".jsonl"):
            return FileKind.MAIN
        if name in PROJECT_SIDECAR_NAMES:
            return FileKind.PROJECT_SIDECAR
        return FileKind.UNKNOWN
    return FileKind.UNKNOWN


def scan(root: Path) -> Scan:
    root = Path(root)
    out = Scan()
    mains: dict[tuple[str, str], Path] = {}
    agents: dict[tuple[str, str], list[Path]] = {}
    metas: list[Path] = []
    for path in sorted(p for p in root.rglob("*") if p.is_file()):
        parts = path.relative_to(root).parts
        kind = _classify(parts)
        if kind is FileKind.MAIN:
            mains[(parts[0], path.stem)] = path
        elif kind is FileKind.SUBAGENT:
            agents.setdefault((parts[0], parts[1]), []).append(path)
        elif kind is FileKind.AGENT_META:
            metas.append(path)
        elif kind is FileKind.UNKNOWN:
            out.unknown.append(path)
        else:
            out.skipped[kind] += 1
    transcripts = {p for files in agents.values() for p in files}
    for meta in metas:
        if meta.with_name(meta.name.removesuffix(".meta.json") + ".jsonl") in transcripts:
            continue  # a bundle file's meta, read by `build` beside its agent transcript
        out.skipped[FileKind.ORPHAN_AGENT_META] += 1
    for key in sorted(set(mains) | set(agents)):
        sid = key[1]
        # FALLBACK-OK: CONTRACT — a session may hold only its main transcript, with no agent files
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
    if main is not None and main.stem != ref.session_id:
        raise ValueError(f"main transcript {main} does not match session {ref.session_id}")
    if any(p.parents[1].name != ref.session_id or p.parents[2] != folder for p in agents):
        raise ValueError(f"agent transcripts outside {folder}/{ref.session_id}/subagents")
    return Layout(folder.parent, folder, main, agents)
