import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import unquote

try:
    from .service import append_override, decide_and_build_record
except ImportError:
    from service import append_override, decide_and_build_record

try:
    import boto3
    from botocore.exceptions import ClientError
except ImportError:  # pragma: no cover - allows pure unit testing without boto3 installed
    boto3 = None

    class ClientError(Exception):
        def __init__(self, error_response: dict[str, Any], operation_name: str = "") -> None:
            super().__init__(operation_name)
            self.response = error_response


_DEFAULT_POLICY_PATH = Path(__file__).resolve().parents[1] / "config" / "autofire_policy.json"
_VALID_OUTCOMES = {"BLOCK_AI", "GATE_REVIEW", "AUTO_FIRE"}
_SAFE_IDEMPOTENCY_KEY_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,255}")
_INTERNAL_RECORD_FIELDS = frozenset({"applied_override_ids"})


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _resolve_cors_origin(event: dict[str, Any] | None = None) -> str | None:
    raw = os.environ.get("CORS_ALLOW_ORIGIN", "")
    configured = [o.strip() for o in raw.split(",") if o.strip()]
    if not configured:
        return None
    if "*" in configured:
        return "*"
    headers = (event or {}).get("headers")
    req_origin = None
    if isinstance(headers, dict):
        req_origin = next(
            (v for k, v in headers.items() if isinstance(k, str) and k.lower() == "origin"),
            None,
        )
    if isinstance(req_origin, str) and req_origin in configured:
        return req_origin
    return configured[0]


def _response(
    status_code: int,
    body: dict[str, Any],
    event: dict[str, Any] | None = None,
) -> dict[str, Any]:
    headers = {
        "Content-Type": "application/json",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Vary": "Origin",
    }
    allow_origin = _resolve_cors_origin(event)
    if allow_origin is not None:
        headers["Access-Control-Allow-Origin"] = allow_origin
    return {
        "statusCode": status_code,
        "headers": headers,
        "body": json.dumps(body),
    }


def _load_policy() -> dict[str, Any]:
    policy_path = Path(os.environ.get("POLICY_PATH", str(_DEFAULT_POLICY_PATH)))
    return json.loads(policy_path.read_text(encoding="utf-8"))


def _parse_body(event: dict[str, Any]) -> dict[str, Any]:
    raw = event.get("body")
    if raw is None:
        return {}
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str):
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            raise ValueError("Request body must be a JSON object.")
        return parsed
    raise ValueError("Request body must be a JSON object or string.")


def _is_non_empty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _is_safe_idempotency_key(value: Any) -> bool:
    return (
        isinstance(value, str)
        and ".." not in value
        and _SAFE_IDEMPOTENCY_KEY_RE.fullmatch(value) is not None
    )


def _serialize_record(record: dict[str, Any] | None) -> dict[str, Any] | None:
    if record is None:
        return None
    return {k: v for k, v in record.items() if k not in _INTERNAL_RECORD_FIELDS}


def _is_conditional_check_failed(exc: Exception) -> bool:
    if isinstance(exc, ClientError):
        return exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException"
    return getattr(exc, "response", {}).get("Error", {}).get("Code") == "ConditionalCheckFailedException"


def _get_table(table: Any = None) -> Any:
    if table is not None:
        return table
    return boto3.resource("dynamodb").Table(os.environ["DECISIONS_TABLE_NAME"])


def _get_s3(s3_client: Any = None) -> Any:
    if s3_client is not None:
        return s3_client
    return boto3.client("s3")


def _get_sns(sns_client: Any = None) -> Any:
    if sns_client is not None:
        return sns_client
    return boto3.client("sns")


def handle_decision(
    event: dict[str, Any],
    *,
    policy: dict[str, Any] | None = None,
    table: Any = None,
    s3_client: Any = None,
    bucket_name: str | None = None,
) -> dict[str, Any]:
    """POST /decisions: deduplicate in DynamoDB, snapshot raw payload to S3, persist DecisionRecord.

    Never publishes to SNS.
    """
    try:
        payload = _parse_body(event)
    except (ValueError, json.JSONDecodeError):
        return _response(400, {"error": "invalid_json_body"}, event)

    idempotency_key = payload.get("idempotency_key")
    decision_input = payload.get("decision_input")
    if not _is_non_empty_str(idempotency_key) or not isinstance(decision_input, dict):
        return _response(400, {"error": "missing_idempotency_key_or_decision_input"}, event)
    if not _is_safe_idempotency_key(idempotency_key):
        return _response(400, {"error": "invalid_idempotency_key"}, event)

    policy = policy if policy is not None else _load_policy()
    table = _get_table(table)
    s3_client = _get_s3(s3_client)
    bucket = bucket_name or os.environ["REPLAY_BUCKET_NAME"]

    # Check if already processed before writing raw snapshot.
    existing = table.get_item(Key={"idempotency_key": idempotency_key}).get("Item")
    if existing is not None:
        return _response(200, {"deduplicated": True, "record": _serialize_record(existing)}, event)

    record = decide_and_build_record(
        policy,
        decision_input,
        idempotency_key=idempotency_key,
    )

    try:
        table.put_item(
            Item=record,
            ConditionExpression="attribute_not_exists(idempotency_key)",
        )
    except Exception as exc:
        if _is_conditional_check_failed(exc):
            existing = table.get_item(Key={"idempotency_key": idempotency_key}).get("Item")
            return _response(
                200,
                {"deduplicated": True, "record": _serialize_record(existing)},
                event,
            )
        raise

    # Persist immutable raw payload snapshot in S3 after winning the idempotency lock.
    s3_key = f"raw-payloads/{idempotency_key}.json"
    snapshot_warning: str | None = None
    try:
        s3_client.put_object(
            Bucket=bucket,
            Key=s3_key,
            Body=json.dumps(payload, sort_keys=True).encode("utf-8"),
            ContentType="application/json",
        )
    except Exception:
        snapshot_warning = "s3_snapshot_failed"

    body: dict[str, Any] = {
        "deduplicated": False,
        "s3_key": s3_key,
        "record": _serialize_record(record),
    }
    if snapshot_warning is not None:
        body["warning"] = snapshot_warning
    return _response(201, body, event)


def handle_override(
    event: dict[str, Any],
    *,
    policy: dict[str, Any] | None = None,
    table: Any = None,
    sns_client: Any = None,
    topic_arn: str | None = None,
) -> dict[str, Any]:
    """POST /overrides: append OverrideEntry to immutable DecisionRecord; publish SNS only if approved.

    Never publishes SNS on BLOCK_AI decisions or forbidden LLM actions.
    """
    try:
        payload = _parse_body(event)
    except (ValueError, json.JSONDecodeError):
        return _response(400, {"error": "invalid_json_body"}, event)

    idempotency_key = payload.get("idempotency_key")
    actor_id = payload.get("actor_id")
    new_outcome = payload.get("new_outcome")
    reason = payload.get("reason")
    override_id = payload.get("override_id")

    if (
        not _is_non_empty_str(idempotency_key)
        or not _is_non_empty_str(actor_id)
        or not _is_non_empty_str(reason)
        or new_outcome not in _VALID_OUTCOMES
        or (override_id is not None and not _is_non_empty_str(override_id))
    ):
        return _response(400, {"error": "invalid_override_request"}, event)

    policy = policy if policy is not None else _load_policy()
    table = _get_table(table)

    existing = table.get_item(Key={"idempotency_key": idempotency_key}).get("Item")
    if existing is None:
        return _response(404, {"error": "decision_not_found"}, event)

    # Deduplicate retried overrides so a client retry never double-appends or double-publishes SNS.
    if override_id is not None and override_id in existing.get("applied_override_ids", ()):
        return _response(
            200,
            {
                "deduplicated": True,
                "record": _serialize_record(existing),
                "sns_published": False,
                "sns_message_id": None,
            },
            event,
        )

    existing_history = existing.get("override_history", [])
    current_outcome = (
        existing_history[-1]["new_outcome"] if existing_history else existing["gate_outcome"]
    )
    override_entry = {
        "actor_id": actor_id,
        "previous_outcome": current_outcome,
        "new_outcome": new_outcome,
        "reason": reason,
        "timestamp": _utc_now_iso(),
    }

    # Validate OverrideEntry against config/schemas.json and outcome chain before updating DynamoDB.
    try:
        append_override(existing, override_entry)
    except ValueError as exc:
        return _response(400, {"error": str(exc)}, event)

    update_kwargs: dict[str, Any] = {
        "Key": {"idempotency_key": idempotency_key},
        "UpdateExpression": (
            "SET override_history = list_append(if_not_exists(override_history, :empty), :entry)"
        ),
        "ExpressionAttributeValues": {
            ":empty": [],
            ":entry": [override_entry],
        },
        "ReturnValues": "ALL_NEW",
    }
    if override_id is not None:
        update_kwargs["UpdateExpression"] += (
            ", applied_override_ids = list_append(if_not_exists(applied_override_ids, :empty_ids), :oid_list)"
        )
        update_kwargs["ExpressionAttributeValues"][":empty_ids"] = []
        update_kwargs["ExpressionAttributeValues"][":oid_list"] = [override_id]
        update_kwargs["ExpressionAttributeValues"][":oid"] = override_id
        update_kwargs["ConditionExpression"] = (
            "attribute_not_exists(applied_override_ids) OR NOT contains(applied_override_ids, :oid)"
        )

    try:
        updated = table.update_item(**update_kwargs)["Attributes"]
    except Exception as exc:
        if _is_conditional_check_failed(exc):
            latest = table.get_item(Key={"idempotency_key": idempotency_key}).get("Item")
            return _response(
                200,
                {
                    "deduplicated": True,
                    "record": _serialize_record(latest),
                    "sns_published": False,
                    "sns_message_id": None,
                },
                event,
            )
        raise

    # Defense in depth: never publish SNS for BLOCK_AI decisions or forbidden LLM actions.
    llm_forbidden = set(policy.get("actions", {}).get("llm_forbidden", ()))
    llm_requested_action = existing.get("inputs", {}).get("llm_requested_action")
    can_publish = (
        new_outcome == "AUTO_FIRE"
        and existing.get("gate_outcome") != "BLOCK_AI"
        and llm_requested_action not in llm_forbidden
    )

    sns_published = False
    sns_message_id: str | None = None
    if can_publish:
        sns_client = _get_sns(sns_client)
        target_arn = topic_arn or os.environ["DISPATCH_ALERTS_TOPIC_ARN"]
        pub_res = sns_client.publish(
            TopicArn=target_arn,
            Subject=f"FogGuard AI Approved Override: {existing['decision_id']}",
            Message=json.dumps(
                {
                    "decision_id": existing["decision_id"],
                    "idempotency_key": idempotency_key,
                    "policy_version": existing["policy_version"],
                    "action": existing.get("inputs", {}).get("action"),
                    "approved_by": actor_id,
                    "reason": reason,
                    "timestamp": override_entry["timestamp"],
                }
            ),
        )
        sns_published = True
        sns_message_id = pub_res.get("MessageId") if isinstance(pub_res, dict) else None

    return _response(
        200,
        {
            "deduplicated": False,
            "record": _serialize_record(updated),
            "sns_published": sns_published,
            "sns_message_id": sns_message_id,
        },
        event,
    )


def handle_get_decision(
    event: dict[str, Any],
    *,
    table: Any = None,
) -> dict[str, Any]:
    """GET /decisions/{idempotency_key}: read authoritative DecisionRecord from DynamoDB."""
    path_params = event.get("pathParameters") or {}
    raw_key = path_params.get("idempotency_key")
    if not _is_non_empty_str(raw_key):
        return _response(400, {"error": "missing_idempotency_key"}, event)

    idempotency_key = unquote(raw_key).strip()
    if not idempotency_key:
        return _response(400, {"error": "missing_idempotency_key"}, event)

    table = _get_table(table)
    item = table.get_item(Key={"idempotency_key": idempotency_key}).get("Item")
    if item is None:
        return _response(404, {"error": "decision_not_found"}, event)

    return _response(200, {"record": _serialize_record(item)}, event)


def decisions_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    return handle_decision(event)


def get_decision_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    return handle_get_decision(event)


def overrides_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    return handle_override(event)
