"""CONTRACT: Claude Code transcript lines and the requestId usage rule (design §4.4).

GUARANTEES:
- `read(path)` returns every JSON-object line as `Line(n, rec, h)` in file
  order: `n` 1-based, `h` = `pointer.content_hash` of the raw line bytes
  (newline included, as the resolver hashes them). Blank lines are skipped;
  unparsable or non-object lines are counted, never fatal.
- `select_final(group)` applies the session-viz-proto grouper rule to the
  assistant records of one requestId in file order: `<synthetic>` records
  dropped (all synthetic -> None); final = the last record with a
  `stop_reason`, else the last record with `cut_off = True`; a final record
  with zero usage loses to the records that carry usage (the rule is re-run
  over those). Usage is read from that ONE record, never summed.
- `tokens(usage)` maps one usage object to the canonical `*_tok` fields:
  `cache_write_tok` = the flat `cache_creation_input_tokens`; the 5m/1h tiers
  from `cache_creation`, or None for both when the tiers are absent or both
  zero while the flat total is positive (the Pricer then prices the flat
  total at the 5m rate); `reasoning_tok` from `usage.output_tokens_details.thinking_tokens` (inside
  `out_tok`); `context_tokens` = in + cache_read + cache_write.
- `ts_ms` converts an ISO timestamp to integer epoch ms (None for none).
- The record-type set is closed (D60): `HANDLED` is what the adapter models, `IGNORED`
  names every other type it reads and drops with a one-line reason, keyed by `type`, or by
  `type/subtype` where the subtype decides (`system/*`, `attachment/*`; `record_key` returns that
  key). `unhandled_key` returns None for both sets and the record type for anything else, which the
  caller counts (never fatal, never guessed).
EXPECTS: Claude Code JSONL transcripts, plain or gzip (`read` opens either through `sourcefile`; line
  numbers and hashes are those of the decompressed text).
FAILURE BEHAVIOR: a malformed timestamp string raises ValueError (corrupt
  source, surfaced rather than guessed).
DOES NOT: attribute records to transcripts (attribution.py) or build ops.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from botsworth import pointer
from botsworth.sourcefile import open_source

SYNTHETIC = "<synthetic>"
USAGE_KEYS = ("input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")

# The record-type set is closed (D60): HANDLED is modelled, IGNORED names every type
# (or `type/subtype` pair) the adapter reads and deliberately drops, with its reason; anything else
# is counted in `Bundle.unhandled` and reaches the ingest report.
HANDLED = frozenset(
    {
        "assistant",
        "user",
        "queue-operation",
        "custom-title",
        "ai-title",
        "summary",
        "system/compact_boundary",
        "attachment/queued_command",
    }
)

IGNORED: dict[str, str] = {
    # records seen in compressed transcripts (D62)
    "agent-setting": "an agent name; no usage, cost, model, requestId or timing",
    "data-flow-incomplete": "an int code list; no usage, cost, model, requestId or timing",
    "data-flow-records": "references to response_id and tool_use_id only; no usage, cost or timing",
    "derived-from": "parent session link (via compact, clear or subprocess); no usage, cost or timing",
    "attachment/already_read_file": "file-content attachment like attachment/file; no usage, cost or "
    "turn boundary",
    "attachment/max_turns_reached": "a stop signal (maxTurns, turnCount, exitCommitted); no usage, "
    "cost or time of its own",
    "dev-mods": "folder and session id only; no timestamp, usage or cost",
    "system/model_refusal_no_fallback": "refusal warning; its requestId and model are on the assistant "
    "record and the synthetic api_error record that follow, so only the refusal category is dropped",
    "history-suppression": "a migration marker whose own `ts` is not a turn time; no usage or cost",
    # request plumbing
    "api-request": "no usage tokens; its timestamp is the call-start candidate for most calls "
    "(calls.py clock rule), never counted as data",
    "api-request-blob": "request body copy; no usage, cost, turn boundary or timestamp",
    "api-request-shape": "request shape metadata; no usage, cost, turn boundary or timestamp",
    "atis-latch": "prompt-cache latch state; no usage, cost or turn boundary",
    "bridge-session": "desktop-bridge bookkeeping; no usage, cost or turn boundary",
    "session-owner": "account and org ids only; the account key comes from the provider, not this record",
    "continued-in": "fork continuation pointer; the continued transcript carries the records",
    "fork-context-ref": "inherited parent seed of a fork; the parent transcript owns those records "
    "(attribution.py), and it carries no usage, cost or turn boundary",
    "last-prompt": "pointer to the last prompt leaf; prompt text is not stored (D39)",
    "cost-state": "Claude's own running total; cost is computed per requestId from usage (known gap: "
    "Haiku >100k tier pricing and calls no log line shows, T1152 facts)",
    "mode": "session mode label; no effect on cost, tokens or turns",
    "permission-mode": "permission label; no effect on cost, tokens or turns",
    "agent-name": "display name of an agent; no usage, cost or turn boundary",
    "tools-used": "tool inventory; no usage, cost or turn boundary",
    "file-history-snapshot": "editor snapshot; content is not stored (D39); no usage, cost or turn boundary",
    "file-history-delta": "editor delta; content is not stored (D39); its timestamp can set a call start",
    # system subtypes other than compact_boundary
    "system/turn_duration": "per-turn duration not read; turn time comes from the clock rule",
    "system/stop_hook_summary": "hook outcome text; no usage, cost or turn boundary",
    "system/away_summary": "idle summary text; no usage, cost or turn boundary",
    "system/local_command": "local slash-command result; no usage, cost or turn boundary",
    "system/informational": "informational text; no usage, cost or turn boundary",
    "system/agents_killed": "agent teardown marker; no usage, cost or turn boundary",
    "system/scheduled_task_fire": "scheduled-task marker; its work appears as normal records",
    # attachment subtypes other than queued_command
    "attachment/deferred_tools_record": "deferred tool definitions; no usage, cost or turn boundary",
    "attachment/deferred_tools_delta": "deferred tool definitions; no usage, cost or turn boundary",
    "attachment/hook_success": "hook result text; a hook's time comes from its tool call",
    "attachment/hook_additional_context": "hook-supplied context; no usage, cost or turn boundary",
    "attachment/hook_cancelled": "hook cancellation marker; no usage, cost or turn boundary",
    "attachment/hook_non_blocking_error": "hook error text; no usage, cost or turn boundary",
    "attachment/environment": "environment block; cwd and branch come from the records themselves",
    "attachment/prompt_snapshot": "prompt text copy; text is not stored (D39); its timestamp can set "
    "a call start",
    "attachment/total_tokens_reminder": "injected token reminder; no usage, cost or turn boundary",
    "attachment/silent_turn_reminder": "injected turn reminder; no usage, cost or turn boundary",
    "attachment/task_reminder": "injected task reminder; no usage, cost or turn boundary",
    "attachment/task_status": "task status text; no usage, cost or turn boundary",
    "attachment/budget_usd": "injected budget note; no usage, cost or turn boundary",
    "attachment/read_truncation_notice": "read-truncation notice; no usage, cost or turn boundary",
    "attachment/command_permissions": "permission decision for a command; no usage, cost or turn boundary",
    "attachment/mcp_instructions_delta": "MCP server instructions; no usage, cost or turn boundary",
    "attachment/agent_listing_delta": "available-agent listing; no usage, cost or turn boundary",
    "attachment/skill_listing": "available-skill listing; no usage, cost or turn boundary",
    "attachment/invoked_skills": "invoked-skill list; skill attribution comes from the records (D15)",
    "attachment/skill_mention": "skill mention text; no usage, cost or turn boundary",
    "attachment/dynamic_skill": "dynamic-skill definition; no usage, cost or turn boundary",
    "attachment/plugin_note": "plugin note text; no usage, cost or turn boundary",
    "attachment/nested_memory": "memory text; not stored (D39); no usage, cost or turn boundary",
    "attachment/date": "injected date line; no usage, cost or turn boundary",
    "attachment/model": "injected model line; a call's model comes from its own message",
    "attachment/instructions": "system instructions; not stored (D39); no usage, cost or turn boundary",
    "attachment/session_context": "session context block; no usage, cost or turn boundary",
    "attachment/credential_org": "org id for the credential; no usage, cost or turn boundary",
    "attachment/team_context": "team context block; no usage, cost or turn boundary",
    "attachment/auto_mode": "auto-mode state label; no usage, cost or turn boundary",
    "attachment/remote_session_change": "remote-session flag; no usage, cost or turn boundary",
    "attachment/session_cron_carry": "carried cron flag; no usage, cost or turn boundary",
    "attachment/plan_mode": "plan-mode flag; no usage, cost or turn boundary",
    "attachment/plan_mode_exit": "plan-mode exit flag; no usage, cost or turn boundary",
    "attachment/edited_text_file": "edited-file content; text is not stored (D39); no usage, cost or "
    "turn boundary",
    "attachment/file": "file content reference; text is not stored (D39); no usage, cost or turn boundary",
    "attachment/compact_file_reference": "file reference after compaction; no usage, cost or turn boundary",
    "attachment/inlined_image_paths": "image path list; no usage, cost or turn boundary",
    "attachment/structured_output": "structured-output shape; no usage, cost or turn boundary",
    "attachment/thinking_drop": "thinking-block drop marker; no usage, cost or turn boundary",
}


def record_key(rec: dict[str, Any]) -> str:
    """The closed-set key of one record: its `type`, or `type/subtype` where the subtype decides."""
    kind = rec.get("type")
    if kind == "system":
        # FALLBACK-OK: D60 — a record the closed set cannot place gets a counted key,
        # never a guess
        return f"system/{rec.get('subtype')}"
    if kind == "attachment":
        att = rec.get("attachment")
        # FALLBACK-OK: D60 — a record the closed set cannot place gets a counted key,
        # never a guess
        return f"attachment/{att.get('type') if isinstance(att, dict) else None}"
    # FALLBACK-OK: D60 — a record the closed set cannot place gets a counted key, never a guess
    return kind if isinstance(kind, str) else "(no type)"


def unhandled_key(rec: dict[str, Any]) -> str | None:
    """None for a handled or ignored record; the record type name otherwise (counted, never guessed)."""
    key = record_key(rec)
    return None if key in HANDLED or key in IGNORED else key


@dataclass(slots=True)
class Line:
    n: int
    rec: dict[str, Any]
    h: str
    copy: bool = False  # uuid owned by an earlier transcript of the bundle (attribution.py)


def read(path: Path) -> tuple[list[Line], int]:
    lines: list[Line] = []
    bad = 0
    with open_source(path) as f:
        for n, raw in enumerate(f, start=1):
            if not raw.strip():
                continue
            try:
                rec = json.loads(raw)
            except (json.JSONDecodeError, UnicodeDecodeError):
                bad += 1  # FALLBACK-OK: build-plan §3 adapters FAILURE (counted, never fatal)
                continue
            if not isinstance(rec, dict):
                bad += 1
                continue
            lines.append(Line(n, rec, pointer.content_hash(raw)))
    return lines, bad


def ts_ms(value: str | None) -> int | None:
    if not value:
        return None  # FALLBACK-OK: design §4.6 time missing
    return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)


def message(rec: dict[str, Any]) -> dict[str, Any]:
    msg = rec.get("message")
    return (
        msg if isinstance(msg, dict) else {}
    )  # FALLBACK-OK: design §4.4 records without a message carry no call


def is_synthetic(rec: dict[str, Any]) -> bool:
    return message(rec).get("model") == SYNTHETIC


def _has_usage(rec: dict[str, Any]) -> bool:
    usage = message(rec).get("usage") or {}  # FALLBACK-OK: design §4.4 absent usage = zero-usage stub
    return any(usage.get(k) for k in USAGE_KEYS)


def _last_finished(group: list[dict[str, Any]]) -> tuple[dict[str, Any], bool]:
    finished = [r for r in group if message(r).get("stop_reason")]
    return (finished[-1], False) if finished else (group[-1], True)


def select_final(group: list[dict[str, Any]]) -> tuple[dict[str, Any], bool] | None:
    real = [r for r in group if not is_synthetic(r)]
    if not real:
        return None
    final, cut_off = _last_finished(real)
    if not _has_usage(final):
        with_usage = [r for r in real if _has_usage(r)]
        if with_usage:
            final, cut_off = _last_finished(with_usage)
    return final, cut_off


def tokens(usage: dict[str, Any]) -> dict[str, int | None]:
    flat = (
        usage.get("cache_creation_input_tokens") or 0
    )  # FALLBACK-OK: design §4.8 absent count = 0 in a present usage
    tiers = usage.get("cache_creation")
    t5 = t1 = None
    if isinstance(tiers, dict):
        t5 = tiers.get("ephemeral_5m_input_tokens") or 0  # FALLBACK-OK: design §4.8 tier present
        t1 = tiers.get("ephemeral_1h_input_tokens") or 0
        if t5 == 0 and t1 == 0 and flat:
            t5 = t1 = None  # tiers say nothing about a positive flat total: priced flat at 5m (§4.7)
    n_in = usage.get("input_tokens") or 0
    details = usage.get("output_tokens_details")  # FALLBACK-OK: design §4.8 — a present usage may
    # lack a count block (a call without thinking)
    n_read = usage.get("cache_read_input_tokens") or 0
    return {
        "in_tok": n_in,
        "out_tok": usage.get("output_tokens") or 0,
        "cache_read_tok": n_read,
        "cache_write_tok": flat,
        "cache_write_5m_tok": t5,
        "cache_write_1h_tok": t1,
        # FALLBACK-OK: design §4.8 — details present but not an object is the same no-thinking state
        "reasoning_tok": details.get("thinking_tokens") if isinstance(details, dict) else None,
        "context_tokens": n_in + n_read + flat,
    }
