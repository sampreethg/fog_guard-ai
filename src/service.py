import copy
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

try:
    from .gate import evaluate_gate
except ImportError:
    from gate import evaluate_gate

_DEFAULT_SCHEMAS_PATH = Path(__file__).resolve().parents[1] / "config" / "schemas.json"


def _load_schemas() -> dict[str, Any]:
    return json.loads(_DEFAULT_SCHEMAS_PATH.read_text(encoding="utf-8"))


def _is_valid_datetime(value: Any) -> bool:
    if not isinstance(value, str) or not value.strip():
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return False
    return True


def _validate_override_entry(entry: Any, schemas: dict[str, Any]) -> None:
    if not isinstance(entry, dict):
        raise ValueError("OverrideEntry must be a dict.")

    defs = schemas["$defs"]
    override_schema = defs["OverrideEntry"]
    allowed_keys = set(override_schema["properties"].keys())
    required_keys = set(override_schema["required"])
    valid_outcomes = set(defs["GateOutcome"]["enum"])

    entry_keys = set(entry.keys())
    if not required_keys.issubset(entry_keys):
        missing = sorted(required_keys - entry_keys)
        raise ValueError(f"OverrideEntry missing required fields: {missing}")
    if override_schema.get("additionalProperties") is False and not entry_keys.issubset(allowed_keys):
        extra = sorted(entry_keys - allowed_keys)
        raise ValueError(f"OverrideEntry contains disallowed fields: {extra}")

    for field in ("actor_id", "reason"):
        val = entry[field]
        if not isinstance(val, str) or not val.strip():
            raise ValueError(f"OverrideEntry.{field} must be a non-empty string.")

    for field in ("previous_outcome", "new_outcome"):
        if entry[field] not in valid_outcomes:
            raise ValueError(f"OverrideEntry.{field} must be one of {sorted(valid_outcomes)}.")

    if not _is_valid_datetime(entry["timestamp"]):
        raise ValueError("OverrideEntry.timestamp must be a valid ISO-8601 date-time string.")


def append_override(
    record: dict[str, Any],
    entry: dict[str, Any],
    *,
    schemas: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Return a new DecisionRecord with `entry` appended to `override_history`.

    Validates `entry` against config/schemas.json ($defs.OverrideEntry) and never
    mutates past override entries or top-level decision fields.
    """
    if not isinstance(record, dict):
        raise ValueError("DecisionRecord must be a dict.")

    loaded_schemas = schemas if schemas is not None else _load_schemas()
    _validate_override_entry(entry, loaded_schemas)

    existing_history = record.get("override_history")
    if not isinstance(existing_history, list):
        raise ValueError("DecisionRecord.override_history must be a list.")

    # Reject inconsistent outcome chains (previous_outcome must match current effective outcome).
    expected_prev = (
        existing_history[-1]["new_outcome"] if existing_history else record.get("gate_outcome")
    )
    if entry["previous_outcome"] != expected_prev:
        raise ValueError(
            f"OverrideEntry.previous_outcome ({entry['previous_outcome']!r}) "
            f"does not match current outcome ({expected_prev!r})."
        )

    # Preserve immutability of both the original record and all past override entries.
    updated_record = copy.deepcopy(record)
    new_entry = copy.deepcopy(entry)
    updated_record["override_history"] = [*updated_record["override_history"], new_entry]
    return updated_record


def decide_and_build_record(
    policy: dict[str, Any],
    decision_input: dict[str, Any],
    *,
    decision_id: str | None = None,
    timestamp: str | None = None,
    idempotency_key: str | None = None,
) -> dict[str, Any]:
    """Evaluate the gate and wrap the result in a DecisionRecord per config/schemas.json."""
    gate_result = evaluate_gate(policy, decision_input)

    record: dict[str, Any] = {
        "decision_id": decision_id or f"dec-{uuid4()}",
        "inputs": copy.deepcopy(decision_input),
        "policy_version": gate_result["policy_version"],
        "gate_outcome": gate_result["gate_outcome"],
        "trigger_reasons": list(gate_result["trigger_reasons"]),
        "override_history": [],
        "timestamp": timestamp
        or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }

    if idempotency_key is not None:
        record["idempotency_key"] = idempotency_key

    return record
