import copy
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src.handler import (  # noqa: E402
    ClientError,
    handle_decision,
    handle_get_decision,
    handle_override,
)


class FakeTable:
    def __init__(self, *, force_race_on_next_put: bool = False) -> None:
        self.items: dict[str, dict] = {}
        self.force_race_on_next_put = force_race_on_next_put

    def get_item(self, Key: dict) -> dict:
        item = self.items.get(Key["idempotency_key"])
        return {"Item": copy.deepcopy(item)} if item is not None else {}

    def put_item(self, Item: dict, ConditionExpression: str | None = None) -> dict:
        key = Item["idempotency_key"]
        if self.force_race_on_next_put:
            self.force_race_on_next_put = False
            self.items.setdefault(key, copy.deepcopy(Item))
            raise ClientError(
                {"Error": {"Code": "ConditionalCheckFailedException"}},
                "PutItem",
            )
        if ConditionExpression and key in self.items:
            raise ClientError(
                {"Error": {"Code": "ConditionalCheckFailedException"}},
                "PutItem",
            )
        self.items[key] = copy.deepcopy(Item)
        return {}

    def update_item(
        self,
        Key: dict,
        UpdateExpression: str,
        ExpressionAttributeValues: dict,
        ReturnValues: str,
        ConditionExpression: str | None = None,
    ) -> dict:
        item = self.items[Key["idempotency_key"]]
        if ConditionExpression and ":oid" in ExpressionAttributeValues:
            oid = ExpressionAttributeValues[":oid"]
            if oid in item.get("applied_override_ids", []):
                raise ClientError(
                    {"Error": {"Code": "ConditionalCheckFailedException"}},
                    "UpdateItem",
                )
        item["override_history"] = [
            *item.get("override_history", []),
            *ExpressionAttributeValues[":entry"],
        ]
        if ":oid_list" in ExpressionAttributeValues:
            item["applied_override_ids"] = [
                *item.get("applied_override_ids", []),
                *ExpressionAttributeValues[":oid_list"],
            ]
        return {"Attributes": copy.deepcopy(item)}


class FakeS3:
    def __init__(self) -> None:
        self.objects: dict[tuple[str, str], bytes] = {}

    def put_object(self, Bucket: str, Key: str, Body: bytes, ContentType: str) -> dict:
        self.objects[(Bucket, Key)] = Body
        return {}


class FakeSNS:
    def __init__(self) -> None:
        self.messages: list[dict] = []

    def publish(self, TopicArn: str, Subject: str, Message: str) -> dict:
        self.messages.append({"TopicArn": TopicArn, "Subject": Subject, "Message": Message})
        return {"MessageId": "msg-1"}


class TestLambdaHandler(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.policy = json.loads((ROOT / "config" / "autofire_policy.json").read_text(encoding="utf-8"))
        cls.cases = json.loads((ROOT / "tests" / "fixtures" / "gate_cases.json").read_text(encoding="utf-8"))

    def _case(self, case_id: str) -> dict:
        return next(c["decision_input"] for c in self.cases if c["id"] == case_id)

    def test_decision_creates_record_and_s3_snapshot_and_deduplicates(self) -> None:
        table = FakeTable()
        s3 = FakeS3()
        event = {
            "body": json.dumps(
                {
                    "idempotency_key": "idem-001",
                    "decision_input": self._case("conflicting_sources"),
                }
            )
        }

        res1 = handle_decision(
            event,
            policy=self.policy,
            table=table,
            s3_client=s3,
            bucket_name="fogguard-replay",
        )
        self.assertEqual(res1["statusCode"], 201)
        body1 = json.loads(res1["body"])
        self.assertFalse(body1["deduplicated"])
        self.assertEqual(body1["record"]["gate_outcome"], "GATE_REVIEW")
        self.assertIn(("fogguard-replay", "raw-payloads/idem-001.json"), s3.objects)

        # Duplicate replay returns existing record without writing S3 again.
        res2 = handle_decision(
            event,
            policy=self.policy,
            table=table,
            s3_client=s3,
            bucket_name="fogguard-replay",
        )
        self.assertEqual(res2["statusCode"], 200)
        body2 = json.loads(res2["body"])
        self.assertTrue(body2["deduplicated"])
        self.assertEqual(body2["record"]["decision_id"], body1["record"]["decision_id"])
        self.assertEqual(len(s3.objects), 1)

    def test_decision_conditional_check_race_returns_existing(self) -> None:
        table = FakeTable(force_race_on_next_put=True)
        s3 = FakeS3()
        event = {
            "body": json.dumps(
                {
                    "idempotency_key": "idem-race",
                    "decision_input": self._case("fresh_quorum_red_advisory"),
                }
            )
        }

        res = handle_decision(
            event,
            policy=self.policy,
            table=table,
            s3_client=s3,
            bucket_name="fogguard-replay",
        )
        self.assertEqual(res["statusCode"], 200)
        body = json.loads(res["body"])
        self.assertTrue(body["deduplicated"])
        self.assertEqual(body["record"]["idempotency_key"], "idem-race")
        self.assertEqual(len(s3.objects), 0)

    def test_override_publishes_sns_only_for_approved_non_blocked_decision(self) -> None:
        table = FakeTable()
        s3 = FakeS3()
        sns = FakeSNS()

        # 1. GATE_REVIEW approved by dispatcher -> publishes SNS.
        handle_decision(
            {"body": json.dumps({"idempotency_key": "idem-rev", "decision_input": self._case("conflicting_sources")})},
            policy=self.policy,
            table=table,
            s3_client=s3,
            bucket_name="fogguard-replay",
        )
        ov1 = handle_override(
            {
                "body": json.dumps(
                    {
                        "idempotency_key": "idem-rev",
                        "override_id": "ov-001",
                        "actor_id": "dispatcher-01",
                        "new_outcome": "AUTO_FIRE",
                        "reason": "Verified on CCTV.",
                        # Attempted tamper fields must be ignored.
                        "gate_outcome": "AUTO_FIRE",
                        "policy_version": "0.0.0",
                    }
                )
            },
            policy=self.policy,
            table=table,
            sns_client=sns,
            topic_arn="arn:aws:sns:ap-south-1:123456789012:fogguard-alerts",
        )
        self.assertEqual(ov1["statusCode"], 200)
        ov1_body = json.loads(ov1["body"])
        self.assertFalse(ov1_body["deduplicated"])
        self.assertTrue(ov1_body["sns_published"])
        self.assertEqual(ov1_body["sns_message_id"], "msg-1")
        self.assertEqual(ov1_body["record"]["gate_outcome"], "GATE_REVIEW")
        self.assertEqual(ov1_body["record"]["policy_version"], self.policy["policy_version"])
        self.assertEqual(len(ov1_body["record"]["override_history"]), 1)
        self.assertEqual(len(sns.messages), 1)

        # Retry with the same override_id must NOT double-append or double-publish SNS.
        ov1_retry = handle_override(
            {
                "body": json.dumps(
                    {
                        "idempotency_key": "idem-rev",
                        "override_id": "ov-001",
                        "actor_id": "dispatcher-01",
                        "new_outcome": "AUTO_FIRE",
                        "reason": "Verified on CCTV.",
                    }
                )
            },
            policy=self.policy,
            table=table,
            sns_client=sns,
            topic_arn="arn:aws:sns:ap-south-1:123456789012:fogguard-alerts",
        )
        self.assertEqual(ov1_retry["statusCode"], 200)
        ov1_retry_body = json.loads(ov1_retry["body"])
        self.assertTrue(ov1_retry_body["deduplicated"])
        self.assertFalse(ov1_retry_body["sns_published"])
        self.assertEqual(len(ov1_retry_body["record"]["override_history"]), 1)
        self.assertEqual(len(sns.messages), 1)

        # 2. BLOCK_AI (LLM sns_broadcast attempt) -> MUST NOT publish SNS even on override.
        handle_decision(
            {"body": json.dumps({"idempotency_key": "idem-blk", "decision_input": self._case("llm_sns_broadcast_blocked")})},
            policy=self.policy,
            table=table,
            s3_client=s3,
            bucket_name="fogguard-replay",
        )
        ov2 = handle_override(
            {
                "body": json.dumps(
                    {
                        "idempotency_key": "idem-blk",
                        "actor_id": "dispatcher-01",
                        "new_outcome": "AUTO_FIRE",
                        "reason": "Attempted override of blocked LLM request.",
                    }
                )
            },
            policy=self.policy,
            table=table,
            sns_client=sns,
            topic_arn="arn:aws:sns:ap-south-1:123456789012:fogguard-alerts",
        )
        self.assertEqual(ov2["statusCode"], 200)
        ov2_body = json.loads(ov2["body"])
        self.assertFalse(ov2_body["sns_published"])
        self.assertEqual(len(sns.messages), 1)

    def test_s3_snapshot_failure_returns_warning_without_losing_record(self) -> None:
        class FailingS3:
            def put_object(self, **kwargs) -> None:
                raise RuntimeError("s3 unavailable")

        table = FakeTable()
        res = handle_decision(
            {
                "body": json.dumps(
                    {
                        "idempotency_key": "idem-s3-fail",
                        "decision_input": self._case("fresh_quorum_red_advisory"),
                    }
                )
            },
            policy=self.policy,
            table=table,
            s3_client=FailingS3(),
            bucket_name="fogguard-replay",
        )
        self.assertEqual(res["statusCode"], 201)
        body = json.loads(res["body"])
        self.assertEqual(body["s3_key"], "raw-payloads/idem-s3-fail.json")
        self.assertEqual(body["warning"], "s3_snapshot_failed")
        self.assertIn("idem-s3-fail", table.items)

    def _assert_cors_headers(self, response: dict) -> None:
        headers = response.get("headers", {})
        self.assertEqual(headers.get("Access-Control-Allow-Methods"), "GET,POST,OPTIONS")
        self.assertEqual(headers.get("Access-Control-Allow-Headers"), "Content-Type")
        self.assertEqual(headers.get("Vary"), "Origin")
        self.assertNotEqual(headers.get("Access-Control-Allow-Origin"), "*")

    def test_get_decision_returns_record_or_error(self) -> None:
        table = FakeTable()
        s3 = FakeS3()

        missing_param = handle_get_decision({"pathParameters": {}}, table=table)
        self.assertEqual(missing_param["statusCode"], 400)
        self.assertEqual(json.loads(missing_param["body"])["error"], "missing_idempotency_key")
        self._assert_cors_headers(missing_param)

        not_found = handle_get_decision(
            {"pathParameters": {"idempotency_key": "idem-missing"}},
            table=table,
        )
        self.assertEqual(not_found["statusCode"], 404)
        self.assertEqual(json.loads(not_found["body"])["error"], "decision_not_found")
        self._assert_cors_headers(not_found)

        created = handle_decision(
            {
                "body": json.dumps(
                    {
                        "idempotency_key": "idem-readback-01",
                        "decision_input": self._case("conflicting_sources"),
                    }
                )
            },
            policy=self.policy,
            table=table,
            s3_client=s3,
            bucket_name="fogguard-replay",
        )
        created_record = json.loads(created["body"])["record"]

        found = handle_get_decision(
            {"pathParameters": {"idempotency_key": "idem-readback-01"}},
            table=table,
        )
        self.assertEqual(found["statusCode"], 200)
        self._assert_cors_headers(found)
        found_body = json.loads(found["body"])
        self.assertEqual(found_body["record"]["decision_id"], created_record["decision_id"])
        self.assertEqual(found_body["record"]["idempotency_key"], "idem-readback-01")

    def test_same_override_id_allowed_across_different_decisions(self) -> None:
        table = FakeTable()
        s3 = FakeS3()
        sns = FakeSNS()

        for idem_key in ("idem-cross-a", "idem-cross-b"):
            handle_decision(
                {"body": json.dumps({"idempotency_key": idem_key, "decision_input": self._case("conflicting_sources")})},
                policy=self.policy,
                table=table,
                s3_client=s3,
                bucket_name="fogguard-replay",
            )

        for idem_key in ("idem-cross-a", "idem-cross-b"):
            res = handle_override(
                {
                    "body": json.dumps(
                        {
                            "idempotency_key": idem_key,
                            "override_id": "ov-shared",
                            "actor_id": "dispatcher-01",
                            "new_outcome": "AUTO_FIRE",
                            "reason": "Verified on CCTV.",
                        }
                    )
                },
                policy=self.policy,
                table=table,
                sns_client=sns,
                topic_arn="arn:aws:sns:ap-south-1:123456789012:fogguard-alerts",
            )
            self.assertEqual(res["statusCode"], 200)
            body = json.loads(res["body"])
            self.assertFalse(body["deduplicated"])
            self.assertTrue(body["sns_published"])
            self.assertEqual(len(body["record"]["override_history"]), 1)

        self.assertEqual(len(sns.messages), 2)

    def test_cors_allowlist_echoes_matching_origin_only(self) -> None:
        table = FakeTable()
        with mock.patch.dict(
            os.environ,
            {"CORS_ALLOW_ORIGIN": "http://localhost:5173,http://127.0.0.1:5173"},
        ):
            r_local = handle_get_decision(
                {"pathParameters": {"idempotency_key": "missing"}, "headers": {"origin": "http://localhost:5173"}},
                table=table,
            )
            self.assertEqual(r_local["headers"]["Access-Control-Allow-Origin"], "http://localhost:5173")
            self.assertEqual(r_local["headers"]["Vary"], "Origin")

            r_ip = handle_get_decision(
                {"pathParameters": {"idempotency_key": "missing"}, "headers": {"Origin": "http://127.0.0.1:5173"}},
                table=table,
            )
            self.assertEqual(r_ip["headers"]["Access-Control-Allow-Origin"], "http://127.0.0.1:5173")

            r_evil = handle_get_decision(
                {"pathParameters": {"idempotency_key": "missing"}, "headers": {"ORIGIN": "http://127.0.0.1:5173"}},
                table=table,
            )
            self.assertEqual(r_evil["headers"]["Access-Control-Allow-Origin"], "http://127.0.0.1:5173")

            r_untrusted = handle_get_decision(
                {"pathParameters": {"idempotency_key": "missing"}, "headers": {"origin": "https://evil.example"}},
                table=table,
            )
            self.assertEqual(r_untrusted["headers"]["Access-Control-Allow-Origin"], "http://localhost:5173")

        with mock.patch.dict(os.environ, {"CORS_ALLOW_ORIGIN": " , , "}):
            r_empty = handle_get_decision(
                {"pathParameters": {"idempotency_key": "missing"}, "headers": {"origin": "http://localhost:5173"}},
                table=table,
            )
            self.assertNotIn("Access-Control-Allow-Origin", r_empty["headers"])

    def test_decision_invalid_json_preserves_origin_cors_and_rejects_non_object(self) -> None:
        table = FakeTable()
        s3 = FakeS3()
        with mock.patch.dict(
            os.environ,
            {"CORS_ALLOW_ORIGIN": "http://localhost:5173,http://127.0.0.1:5173"},
        ):
            for bad_body in ("{not-json", "[]", '"hello"'):
                with self.subTest(body=bad_body):
                    res = handle_decision(
                        {
                            "body": bad_body,
                            "headers": {"Origin": "http://127.0.0.1:5173"},
                        },
                        policy=self.policy,
                        table=table,
                        s3_client=s3,
                        bucket_name="fogguard-replay",
                    )
                    self.assertEqual(res["statusCode"], 400)
                    self.assertEqual(json.loads(res["body"])["error"], "invalid_json_body")
                    self.assertEqual(
                        res["headers"]["Access-Control-Allow-Origin"],
                        "http://127.0.0.1:5173",
                    )
                    self.assertEqual(res["headers"]["Vary"], "Origin")

    def test_decision_rejects_unsafe_idempotency_key_before_writes(self) -> None:
        table = FakeTable()
        s3 = FakeS3()
        unsafe_keys = [
            "../escape",
            "prefix/key",
            "prefix\\key",
            ".",
            "..",
            "idem..01",
            "idem key",
            "idem%2Fkey",
            "-leading-dash",
            ".leading-dot",
            "idem-newline\n",
            "a" * 257,
        ]
        with mock.patch.dict(
            os.environ,
            {"CORS_ALLOW_ORIGIN": "http://localhost:5173,http://127.0.0.1:5173"},
        ):
            for bad_key in unsafe_keys:
                with self.subTest(idempotency_key=bad_key):
                    res = handle_decision(
                        {
                            "body": json.dumps(
                                {
                                    "idempotency_key": bad_key,
                                    "decision_input": self._case("conflicting_sources"),
                                }
                            ),
                            "headers": {"origin": "http://127.0.0.1:5173"},
                        },
                        policy=self.policy,
                        table=table,
                        s3_client=s3,
                        bucket_name="fogguard-replay",
                    )
                    self.assertEqual(res["statusCode"], 400)
                    self.assertEqual(json.loads(res["body"])["error"], "invalid_idempotency_key")
                    self.assertEqual(
                        res["headers"]["Access-Control-Allow-Origin"],
                        "http://127.0.0.1:5173",
                    )

        self.assertEqual(table.items, {})
        self.assertEqual(s3.objects, {})

    def test_internal_tracking_fields_not_leaked_in_api_responses(self) -> None:
        schemas = json.loads((ROOT / "config" / "schemas.json").read_text(encoding="utf-8"))
        decision_schema = schemas["$defs"]["DecisionRecord"]
        allowed_keys = set(decision_schema["properties"].keys())
        required_keys = set(decision_schema["required"])

        table = FakeTable()
        s3 = FakeS3()
        sns = FakeSNS()
        decision_event = {
            "body": json.dumps(
                {
                    "idempotency_key": "idem-schema-01",
                    "decision_input": self._case("conflicting_sources"),
                }
            )
        }

        created = handle_decision(
            decision_event,
            policy=self.policy,
            table=table,
            s3_client=s3,
            bucket_name="fogguard-replay",
        )
        self.assertEqual(created["statusCode"], 201)

        override_event = {
            "body": json.dumps(
                {
                    "idempotency_key": "idem-schema-01",
                    "override_id": "ov-schema-1",
                    "actor_id": "dispatcher-01",
                    "new_outcome": "AUTO_FIRE",
                    "reason": "Verified on CCTV.",
                }
            )
        }
        ov_res = handle_override(
            override_event,
            policy=self.policy,
            table=table,
            sns_client=sns,
            topic_arn="arn:aws:sns:ap-south-1:123456789012:fogguard-alerts",
        )
        ov_retry = handle_override(
            override_event,
            policy=self.policy,
            table=table,
            sns_client=sns,
            topic_arn="arn:aws:sns:ap-south-1:123456789012:fogguard-alerts",
        )
        get_res = handle_get_decision(
            {"pathParameters": {"idempotency_key": "idem-schema-01"}},
            table=table,
        )
        dup_res = handle_decision(
            decision_event,
            policy=self.policy,
            table=table,
            s3_client=s3,
            bucket_name="fogguard-replay",
        )

        # Internal tracking field stays persisted in DynamoDB for atomic retry dedup.
        self.assertEqual(table.items["idem-schema-01"]["applied_override_ids"], ["ov-schema-1"])

        for label, response in (
            ("POST /decisions", created),
            ("POST /overrides", ov_res),
            ("POST /overrides retry", ov_retry),
            ("GET /decisions/{key}", get_res),
            ("POST /decisions dedup", dup_res),
        ):
            with self.subTest(endpoint=label):
                record = json.loads(response["body"])["record"]
                self.assertNotIn("applied_override_ids", record)
                self.assertTrue(required_keys.issubset(record.keys()))
                self.assertTrue(set(record.keys()).issubset(allowed_keys))


if __name__ == "__main__":
    unittest.main()
