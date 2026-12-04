"""CONTRACT: Codex rollout records -> timestamps, token counts, call identity (design §4.4).

GUARANTEES:
- `read_lines(path)` returns the file's complete lines (bytes, 1-based by list
  index + 1) and whether a trailing partial line was dropped.
- `generation(rec)` classifies the first record: `v0` (no `type`/`payload`;
  no timestamps or token events, skipped), `v2` (records carry `ordinal`), else `v1`.
- `TokenTracker.feed(total, last)` applies the extract-codex rule: a
  `token_count` is one llm_call only when `total_token_usage` changes; its
  tokens are `last_token_usage`; a decrease of any total starts a new segment
  (`reset`). Child threads inherit the parent's total as baseline, so usage
  is the sum of `last` values, never the final total.
- `tokens(usage)` maps a Codex usage object to canonical `*_tok` fields:
  `in_tok = input_tokens - cached_input_tokens`, `cache_read_tok = cached`,
  `cache_write_tok = cache_write_input_tokens` (0 when absent; tiers missing,
  design §4.8), `out_tok = output_tokens` (reasoning included),
  `reasoning_tok`, `context_tokens = input_tokens + cache_write`.
- `fingerprint(total, last)` is the occurrence key of a derived call: a hash of
  both usage objects, identical in a fork copy and its source.
- The record-type set is closed (D60): `HANDLED` is what the adapter models and
  `IGNORED` names every other type it reads and drops with a one-line reason, keyed by `type`,
  or by `type/payload.type` where the payload type decides (`event_msg`, `response_item`;
  `record_key` returns that key). `unhandled_key` returns None for both sets and the key for
  anything else, which the caller counts (never fatal, never guessed). `token_count` is in
  `HANDLED` although in a file that carries `token_usage_record` it is deliberately not read:
  the usage source of such a file is `token_usage_record`, and the two streams differ by
  +0.14% input tokens in aggregate (T1152 facts).
EXPECTS: usage objects shaped like `token_count.info.*_token_usage`.
- `read_lines(path)` also reads a `.jsonl.zst` rollout (D62); its lines are those of the decompressed text.
FAILURE BEHAVIOR: none here; malformed lines are counted by the caller.
DOES NOT: price; build ops.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime
from pathlib import Path
from typing import Any

from botsworth.sourcefile import read_source

FIELDS = ("input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens")

# The record-type set is closed (D60): HANDLED is modelled, IGNORED names every type
# (or `type/payload.type` pair) the adapter reads and deliberately drops, with its reason; anything
# else is counted in `Bundle.unhandled` and reaches the ingest report.
HANDLED = frozenset(
    {
        # top-level envelopes
        "event_msg",
        "response_item",
        "token_usage_record",
        "turn_context",
        "session_meta",
        "compacted",
        # event_msg payloads
        "event_msg/task_started",
        "event_msg/task_complete",
        "event_msg/turn_aborted",
        "event_msg/user_message",
        "event_msg/agent_message",
        "event_msg/token_count",
        "event_msg/exec_command_end",
        "event_msg/mcp_tool_call_end",
        "event_msg/patch_apply_end",
        "event_msg/collab_agent_spawn_end",
        "event_msg/context_compacted",
        "event_msg/error",
        "event_msg/stream_error",
        "event_msg/thread_rolled_back",
        "event_msg/thread_name_updated",
        # response_item payloads
        "response_item/message",
        "response_item/reasoning",
        "response_item/function_call",
        "response_item/function_call_output",
        "response_item/custom_tool_call",
        "response_item/custom_tool_call_output",
        "response_item/local_shell_call",
        "response_item/web_search_call",
        "response_item/tool_search_call",
        "response_item/tool_search_output",
        "response_item/image_generation_call",
    }
)

IGNORED: dict[str, str] = {
    # top-level envelopes
    "world_state": "a session-state snapshot; no usage, cost, turn boundary or tool call",
    "inter_agent_communication_metadata": "inter-agent mail routing metadata; the message itself is a record",
    "realtime_item": "realtime (voice) item; no usage, cost or turn boundary",
    # event_msg payloads
    "event_msg/item_completed": "no usage; a completion marker for an item already read, and the duration it "
    "carries for McpToolCall/CommandExecution is not read (tool time comes from /_end and output)",
    "event_msg/thread_settings_applied": "model equals turn_context's in 268 of 268 files; settings carry no "
    "usage, cost or turn boundary",
    "event_msg/agent_reasoning": "reasoning text is not stored (D39); the think step comes from "
    "response_item/reasoning",
    "event_msg/agent_reasoning_section_break": "reasoning formatting; text is not stored (D39); "
    "the think step is response_item/reasoning",
    "event_msg/agent_reasoning_raw_content": "reasoning text is not stored (D39); the think step comes from "
    "response_item/reasoning",
    "event_msg/sub_agent_activity": "progress notice of a spawned agent; its work is the child "
    "rollout's records",
    "event_msg/image_generation_end": "generation marker; the call is response_item/image_generation_call "
    "(no usage tokens)",
    "event_msg/web_search_end": "search result marker; the call is response_item/web_search_call "
    "(no usage tokens)",
    "event_msg/view_image_tool_call": "event_msg copy of a tool call; the call and its time come from "
    "response_item/image_generation_call or the read tool",
    "event_msg/collab_waiting_end": "collab bookkeeping; the spawn pairs from collab_agent_spawn_end",
    "event_msg/collab_close_end": "collab bookkeeping; the spawn pairs from collab_agent_spawn_end",
    "event_msg/collab_agent_interaction_end": "collab bookkeeping; the spawn pairs from "
    "collab_agent_spawn_end",
    "event_msg/collab_resume_end": "collab bookkeeping; the spawn pairs from collab_agent_spawn_end",
    "event_msg/entered_review_mode": "review-mode marker; no usage, cost or turn boundary",
    "event_msg/exited_review_mode": "review-mode marker; no usage, cost or turn boundary",
    # response_item payloads
    "response_item/additional_tools": "tool schemas injected once per file (3 definitions); no usage, cost, "
    "time or turn",
    "response_item/compaction": "an encrypted blob; no usage, cost, time or turn boundary",
    "response_item/configuration_update": "reasoning effort only; no usage, cost, time or turn boundary",
    "response_item/ghost_snapshot": "compaction ghost snapshot; no usage, cost or turn boundary",
    "response_item/agent_message": "inter-agent mail delivered as an item; the say step comes from "
    "event_msg/agent_message",
}


def record_key(rec: dict[str, Any]) -> str:
    """The closed-set key of one record: its `type`, or `type/payload.type` where the payload type decides."""
    kind = rec.get("type")
    if kind in ("event_msg", "response_item"):
        # FALLBACK-OK: D60 — a record the closed set cannot place gets a counted key,
        # never a guess
        p = rec.get("payload")
        sub = p.get("type") if isinstance(p, dict) else None
        return f"{kind}/{sub if isinstance(sub, str) else '(no type)'}"
    # FALLBACK-OK: D60 — a record the closed set cannot place gets a counted key, never a guess
    return kind if isinstance(kind, str) else "(no type)"


def unhandled_key(rec: dict[str, Any]) -> str | None:
    """None for a handled or ignored record; the record-type key otherwise (counted, never guessed)."""
    key = record_key(rec)
    return None if key in HANDLED or key in IGNORED else key


def ms(ts: str | None) -> int | None:
    if not ts:
        return None
    return int(datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp() * 1000)


def read_lines(path: Path) -> tuple[list[bytes], bool]:
    lines = read_source(path).split(b"\n")
    partial = lines.pop() != b""  # the last element is b"" iff the file ends with a newline
    return lines, partial


def generation(rec: dict[str, Any]) -> str:
    if "type" not in rec or "payload" not in rec:
        return "v0"
    return "v2" if "ordinal" in rec else "v1"


def _vec(usage: dict[str, Any]) -> dict[str, int]:
    return {k: usage.get(k) or 0 for k in FIELDS}  # FALLBACK-OK: design §4.4 absent counter = 0


class TokenTracker:
    def __init__(self) -> None:
        self.prev: dict[str, int] | None = None

    def feed(self, total: dict[str, Any], last: dict[str, Any]) -> str:
        """-> "dup" (no change), "call", or "reset" (a decrease: new segment)."""
        cur = _vec(total)
        if self.prev is not None and cur == self.prev:
            return "dup"
        kind = "call"
        if self.prev is not None and any(cur[k] < self.prev[k] for k in FIELDS):
            kind = "reset"
        self.prev = cur
        return kind


def tokens(usage: dict[str, Any]) -> dict[str, int]:
    u = _vec(usage)
    write = usage.get("cache_write_input_tokens") or 0  # FALLBACK-OK: design §4.8 Codex write 0 so far
    return {
        "in_tok": u["input_tokens"] - u["cached_input_tokens"],
        "cache_read_tok": u["cached_input_tokens"],
        "cache_write_tok": write,
        "out_tok": u["output_tokens"],
        "reasoning_tok": u["reasoning_output_tokens"],
        "context_tokens": u["input_tokens"] + write,
    }


def fingerprint(total: dict[str, Any], last: dict[str, Any]) -> str:
    data = json.dumps([_vec(total), _vec(last)], sort_keys=True).encode()
    return hashlib.sha256(data).hexdigest()[:16]
