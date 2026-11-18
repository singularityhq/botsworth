"""CONTRACT: the character sizes the cost estimates need (T1161; data-model.md §2.2 sizes columns).

Method ported from the proven estimation scripts (`T/v3/scripts/levels.py` `_items`/`_allocate`,
`T/v4/proto/data.py` `main_tool_rows`), not reinvented: the same records, the same char units.

GUARANTEES:
- `measure(lines)` walks one transcript (= one thread) in file order and returns
  `ThreadSizes`:
  - `calls[requestId]` -> `CallSizes(out_text_chars, out_tool_chars, new_chars)`.
    `out_text_chars` = chars of the group's assistant `text` blocks;
    `out_tool_chars` = chars of its `tool_use` blocks (`block_chars`, each id counted once);
    `new_chars` = chars of every record that entered the thread after the previous
    call's records and before this call's: user text (string content or text blocks),
    `tool_result` content (`content_chars`), isMeta reminder text and rendered
    attachment content. Records after the last call belong to no call.
  - `tools[tool_use id]` -> `ToolSizes(input_chars, result_chars)`. `input_chars` =
    `block_chars` of the block; `result_chars` = `content_chars` of the paired
    `tool_result` (first result record of the thread), None when no result is
    recorded; a `Skill` tool also adds the skill-body record that follows its
    result (isMeta text whose first line names the skill's base directory, entering
    at the call after the tool's).
- A requestId group and a tool_use id are measured the way `calls.build` builds
  them: every assistant line with a requestId extends its group (non-consecutive
  repeats merge), the first occurrence of a tool_use id owns it.
- Synthetic groups are measured too (they occupy a call position and shift what
  "the previous call" means); `calls.build` drops their ops, the sizes are unused.
EXPECTS: the same `Line` records `calls.build` sees for the transcript.
FAILURE BEHAVIOR: none; every size is a count over the records that exist.
DOES NOT: estimate tokens or money (that is the query layer's job); read any other
  transcript (a thread is measured alone).
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any

from botsworth.adapters.claude.records import Line, message

# The first line of the isMeta record that carries a skill's body (observed in Claude Code logs;
# the same pattern the v3/v4 estimation scripts match).
SKILL_DIR = re.compile(r"^Base directory for this skill:\s*(\S+)")


def block_chars(block: dict[str, Any]) -> int:
    """Chars of one assistant block: its text, or a tool_use's `input` as compact JSON."""
    text = block.get("text")
    if isinstance(text, str):
        return len(text)
    if block.get("type") == "tool_use":
        # FALLBACK-OK: calls.py _tool_call — a tool_use input that is not a dict is normalized {}
        # there; the measure matches its normalization
        return len(json.dumps(block.get("input") or {}, ensure_ascii=False, separators=(",", ":")))
    return 0


def content_chars(content: Any) -> int:
    """Chars of one tool_result content: the string, a text block's text, a thinking block's text,
    else the compact JSON of the value; a nested tool_result recurses."""
    if isinstance(content, str):
        return len(content)
    if isinstance(content, dict):
        if "text" in content:
            return len(content.get("text") or "")  # FALLBACK-OK: calls.py _result_bytes
        return len(json.dumps(content, ensure_ascii=False))
    total = 0
    for b in content or []:
        if isinstance(b, str):
            total += len(b)
        elif isinstance(b, dict):
            if b.get("type") == "text":
                total += len(b.get("text") or "")  # FALLBACK-OK: calls.py _result_bytes
            elif b.get("type") == "tool_result":
                total += content_chars(b.get("content"))
            elif b.get("type") == "thinking":
                total += len(b.get("thinking") or "")  # FALLBACK-OK: calls.py _result_bytes
            else:
                total += len(json.dumps(b, ensure_ascii=False))
    return total


@dataclass(slots=True)
class CallSizes:
    out_text_chars: int = 0
    out_tool_chars: int = 0
    new_chars: int = 0


@dataclass(slots=True)
class ToolSizes:
    input_chars: int = 0
    result_chars: int | None = None


@dataclass(slots=True)
class ThreadSizes:
    calls: dict[str, CallSizes] = field(default_factory=dict)
    tools: dict[str, ToolSizes] = field(default_factory=dict)


def _skill_of(body: str) -> str | None:
    m = SKILL_DIR.match(body.split("\n", 1)[0])
    # FALLBACK-OK: data-model.md §2.2 (T1161) result_chars — only an isMeta text whose first line
    # names the skill's base directory is a skill body; other reminder texts are not one
    return m.group(1).rstrip("/").rsplit("/", 1)[-1] if m else None


def measure(lines: list[Line]) -> ThreadSizes:
    """One thread's sizes; see the CONTRACT for what each field counts."""
    out = ThreadSizes()
    by_num: list[CallSizes] = []  # call n (1-based) -> its sizes, in first-appearance order
    num_of: dict[str, int] = {}
    seen_tools: dict[int, set[str]] = {}  # call n -> tool_use ids already counted in its out chars
    result_line: dict[str, int] = {}  # tool_use id -> line of its first result record
    skill_uses: list[tuple[str, str, int]] = []  # (tool_use id, skill, call n of the use)
    skill_bodies: list[tuple[int, str, int, int]] = []  # (enter call, skill, line, chars)
    cur = 0  # call n whose records were seen last; entering records belong to call cur + 1
    pending = 0  # chars of the records that entered before the next call's first record

    for line in lines:
        rec = line.rec
        kind = rec.get("type")
        if kind == "assistant":
            rid = rec.get("requestId")
            content = message(rec).get("content")
            if rid is not None:  # FALLBACK-OK: design §4.4 — an assistant record without a
                # requestId joins no call group (its tool uses are dropped by calls.build)
                if rid not in num_of:
                    num_of[rid] = len(by_num) + 1
                    by_num.append(CallSizes(new_chars=pending))
                    pending = 0
                    seen_tools[len(by_num)] = set()
                cur = num_of[rid]
                cs = by_num[cur - 1]
                for b in content or []:
                    if not isinstance(b, dict):
                        continue
                    if b.get("type") == "text":
                        cs.out_text_chars += len(b.get("text") or "")  # FALLBACK-OK: calls.py _result_bytes
                    elif b.get("type") == "tool_use" and b.get("id") and b["id"] not in seen_tools[cur]:
                        seen_tools[cur].add(b["id"])
                        cs.out_tool_chars += block_chars(b)
            for b in content or []:
                if isinstance(b, dict) and b.get("type") == "tool_use" and b.get("id"):
                    if b["id"] not in out.tools:
                        out.tools[b["id"]] = ToolSizes(block_chars(b))
                        inp = b.get("input")
                        if (
                            b.get("name") == "Skill"
                            and isinstance(inp, dict)
                            and isinstance(inp.get("skill"), str)
                        ):
                            # FALLBACK-OK: design §4.4 — a tool_use emitted by an assistant record
                            # without a requestId has no call; calls.build drops it as
                            # tool_without_llm (calls.py:426), so these sizes go unused
                            skill_uses.append((b["id"], inp["skill"], num_of.get(rid, 0)))
            continue
        enter = cur + 1
        # FALLBACK-OK: data-model.md §2.2 (T1161) new_chars — a record entering the next call
        # arrives before that call's first record (held in `pending`); a record after the last
        # call of the thread belongs to no call
        cs = by_num[enter - 1] if enter <= len(by_num) else None
        if kind == "attachment":
            rend = rec.get("rendered")
            if not isinstance(rend, list):
                # FALLBACK-OK: D60 — the closed record set includes attachments without
                # rendered content (records.py IGNORED; the fixtures write one too)
                continue
            # FALLBACK-OK: data-model.md §2.2 (T1161) new_chars — rendered content is measured in
            # chars; a piece without content contributes none
            ch = sum(len(x.get("content") or "") if isinstance(x, dict) else len(str(x)) for x in rend)
            if ch:
                if cs is not None:
                    cs.new_chars += ch
                else:
                    pending += ch
            continue
        if kind != "user":
            continue
        content = message(rec).get("content")
        if isinstance(content, str):
            if cs is not None:
                cs.new_chars += len(content)
            else:
                pending += len(content)
            continue
        for b in content or []:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "tool_result":
                ch = content_chars(b.get("content"))
                if cs is not None:
                    cs.new_chars += ch
                else:
                    pending += ch
                tid = b.get("tool_use_id")
                if tid in out.tools and tid not in result_line:
                    result_line[tid] = line.n
                    out.tools[tid].result_chars = ch
            elif b.get("type") == "text":
                body = b.get("text") or ""  # FALLBACK-OK: calls.py _result_bytes
                if cs is not None:
                    cs.new_chars += len(body)
                else:
                    pending += len(body)
                if rec.get("isMeta"):
                    skill = _skill_of(body)
                    if skill is not None:
                        skill_bodies.append((enter, skill, line.n, len(body)))

    for tid, skill, call_num in skill_uses:
        if tid not in result_line:
            # FALLBACK-OK: data-model.md §2.2 (T1161) result_chars — NULL when no result is
            # recorded; with no result there is no body record to add either
            continue
        cands = [
            s for s in skill_bodies if s[0] == call_num + 1 and s[1] == skill and s[2] > result_line[tid]
        ]
        if cands:
            # FALLBACK-OK: data-model.md §2.2 (T1161) result_chars — the body record is added
            # only when one follows the result; a Skill with no body following adds nothing
            out.tools[tid].result_chars += min(cands, key=lambda s: s[2])[3]

    for rid, num in num_of.items():
        out.calls[rid] = by_num[num - 1]
    return out
