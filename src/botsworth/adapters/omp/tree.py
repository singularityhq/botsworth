"""CONTRACT: the omp file tree -> engagement links, and the bundle depth check.

GUARANTEES:
- `link_files(top, facts)` returns one `FileNode` per bundle member, parents
  before children. A child file is `<owner-stem>/<child-stem>.jsonl` and its
  parent file is the layout owner `<dir>.jsonl` (T1152 design A3), never a
  second source.
- A child whose header carries `parentSession` must have it end with the
  layout owner's components relative to the sessions root
  (`<proj>/<name>.jsonl`, `<proj>/<name>/<sub>.jsonl`, or deeper: the owner is
  compared at any depth); a different tail raises
  `BundleRejected("parentSession mismatch <child>")`. A header without
  `parentSession` (CHILD_LEGACY) gets no check; a `parentSession` that is not
  a string raises `BundleRejected("parentSession not a string <child>")`.
- The cause call is recorded evidence only:
  `id`   — exactly one `task` toolResult of the parent lists the child stem in
           `details.results[].id` or `details.progress[].id`; the same stem
           listed by two different task calls raises
           `BundleRejected("child listed by two task calls <stem>")`;
  `name` — else exactly one `eval` call that contains `agent(` in its args,
           contains the child stem as a whole token (a character outside
           `[A-Za-z0-9_-]` on each side) in its args or result content, and
           started before the child's header timestamp;
  `none` — else no cause call (the engagement is parented to the session).
  `time-heuristic` is never produced; `LinkBasis.TIME_HEURISTIC` stays in
  `model.py` for stores written before T1152.
- A bundle member the walk does not reach raises
  `BundleRejected("unreached member <path>")`: discovery only makes a child a
  member through its layout owner, so an unreached member is a bug.
- `spawn_depth` = number of engagement hops from the main transcript.
- `check_depth(ops)` returns op depth by op_id (session = 0) and raises
  `BundleRejected` on a parent cycle or depth > 32 (D18).
EXPECTS: `facts` holds a parsed `FileFacts` for every bundle member; `top` is
  the main transcript at `<root>/<proj>/<name>.jsonl`.
DOES NOT: build ops; read files, the environment or the clock.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

from botsworth.adapters import BundleRejected
from botsworth.adapters.omp.records import FileFacts, ToolFacts, iso_ms
from botsworth.model import LinkBasis, Op

MAX_DEPTH = 32


@dataclass(slots=True)
class FileNode:
    path: Path
    parent: Path | None
    cause_call: str | None  # toolCallId in the parent file
    basis: str | None  # None for the main transcript
    spawn_depth: int


def _whole_token(stem: str, text: str) -> bool:
    return re.search(rf"(?<![A-Za-z0-9_-]){re.escape(stem)}(?![A-Za-z0-9_-])", text) is not None


def _name_evidence(fp: FileFacts, stem: str, child_ms: int | None) -> ToolFacts | None:
    if child_ms is None:
        return None  # FALLBACK-OK: T1152 design A3 — a child with no header time has no `name` evidence
    matches: list[ToolFacts] = []
    for tc in fp.tools.values():
        if tc.name != "eval":
            continue
        args = json.dumps(tc.args)
        if "agent(" not in args:
            continue
        started = tc.start_ms if tc.start_ms is not None else tc.issued_ms
        if started is None or started >= child_ms:
            # FALLBACK-OK: T1152 design A3 — no start time, or not before the child header: no cause
            continue
        result = json.dumps((tc.result or {}).get("content"))
        if _whole_token(stem, args) or _whole_token(stem, result):
            matches.append(tc)
    if len(matches) != 1:
        return None  # FALLBACK-OK: T1152 design A3 — `name` needs exactly one matching eval call
    return matches[0]


def _check_parent_session(child: Path, root: Path, fp: FileFacts) -> None:
    ps = fp.header.get("parentSession")
    if ps is None:
        return  # CHILD_LEGACY: 7 real files carry no parentSession (T1152 design A1)
    if not isinstance(ps, str):
        raise BundleRejected(f"parentSession not a string {child.relative_to(root).as_posix()}", [str(child)])
    owner = child.parent.parent / f"{child.parent.name}.jsonl"
    owner_parts = owner.relative_to(root).parts
    assert len(owner_parts) >= 2, owner_parts
    parts = Path(ps).parts
    if parts[-len(owner_parts) :] != owner_parts:
        raise BundleRejected(f"parentSession mismatch {child.relative_to(root).as_posix()}", [str(child)])


def _cause(fp: FileFacts, cfp: FileFacts, stem: str) -> tuple[str | None, LinkBasis]:
    calls = fp.task_children.get(stem, ())  # FALLBACK-OK: T1152 design A3 — unlisted stem: no id evidence
    if len(calls) > 1:
        # Unobserved on real data (0 instances). Rejecting loudly is deliberate: a cause would be a guess.
        # The rejection is retried on every ingest, so it recovers as soon as the code learns the case; a
        # real instance (a resumed agent is the likely one) needs designed handling, not whole-session loss.
        raise BundleRejected(f"child listed by two task calls {stem}", sorted(calls))
    if calls:
        return next(iter(calls)), LinkBasis.ID
    ev = _name_evidence(fp, stem, iso_ms(cfp.header.get("timestamp")))
    if ev is not None:
        return ev.call_id, LinkBasis.NAME
    return None, LinkBasis.NONE


def link_files(top: Path, facts: dict[Path, FileFacts]) -> list[FileNode]:
    root = top.parent.parent
    nodes = [FileNode(top, None, None, None, 0)]
    queue = [nodes[0]]
    while queue:
        node = queue.pop(0)
        fp = facts[node.path]
        child_dir = node.path.with_suffix("")
        for cp in sorted(p for p in facts if p.parent == child_dir):
            _check_parent_session(cp, root, facts[cp])
            cid, basis = _cause(fp, facts[cp], cp.stem)
            child = FileNode(cp, node.path, cid, basis.value, node.spawn_depth + 1)
            nodes.append(child)
            queue.append(child)
    reached = {n.path for n in nodes}
    for p in sorted(facts):
        if p not in reached:
            raise BundleRejected(f"unreached member {p}", [str(p)])
    return nodes


def check_depth(ops: list[Op]) -> dict[str, int]:
    parent = {o.op_id: o.parent for o in ops}
    depth: dict[str, int] = {}
    for start in parent:
        chain: list[str] = []
        cur: str | None = start
        while cur is not None and cur not in depth:
            if cur in chain:
                raise BundleRejected("parent cycle", chain)
            chain.append(cur)
            cur = parent.get(cur)
        base = -1 if cur is None else depth[cur]
        for i, op_id in enumerate(reversed(chain)):
            depth[op_id] = base + 1 + i
            if depth[op_id] > MAX_DEPTH:
                raise BundleRejected(f"depth > {MAX_DEPTH}", reversed(chain))
    return depth
