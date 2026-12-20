import copy
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from gate import evaluate_gate  # noqa: E402
from service import append_override, decide_and_build_record  # noqa: E402


class TestEvaluateGateFixtures(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.policy = json.loads((ROOT / "config" / "autofire_policy.json").read_text(encoding="utf-8"))
        cls.cases = json.loads((ROOT / "tests" / "fixtures" / "gate_cases.json").read_text(encoding="utf-8"))

    def test_all_fixture_cases(self) -> None:
        for case in self.cases:
            with self.subTest(case=case["id"]):
                policy = copy.deepcopy(self.policy)
                if case["policy_override"] is not None:
                    policy.update(case["policy_override"])

                result = evaluate_gate(policy, case["decision_input"])
                self.assertEqual(result["gate_outcome"], case["expected_outcome"])
                self.assertEqual(result["trigger_reasons"], case["expected_reasons"])
                self.assertFalse(result["allow_llm_auto_sns"])

    def test_dispatcher_override_entry_append(self) -> None:
        decision_input = next(
            c["decision_input"] for c in self.cases if c["id"] == "conflicting_sources"
        )
        gate_result = evaluate_gate(self.policy, decision_input)
        self.assertEqual(gate_result["gate_outcome"], "GATE_REVIEW")

        record = {
            "decision_id": "dec-20261219-001",
            "inputs": copy.deepcopy(decision_input),
            "policy_version": gate_result["policy_version"],
            "gate_outcome": gate_result["gate_outcome"],
            "trigger_reasons": list(gate_result["trigger_reasons"]),
            "override_history": [],
            "timestamp": "2026-12-19T03:55:00Z",
        }

        override_entry = {
            "actor_id": "dispatcher-north-07",
            "previous_outcome": "GATE_REVIEW",
            "new_outcome": "AUTO_FIRE",
            "reason": "Verified highway CCTV feed confirms dense fog (<50m) on NH44.",
            "timestamp": "2026-12-19T03:56:10Z",
        }

        # Append without mutating the original gate_outcome or policy_version.
        updated_record = {
            **record,
            "override_history": [*record["override_history"], override_entry],
        }

        required_override_keys = {
            "actor_id",
            "previous_outcome",
            "new_outcome",
            "reason",
            "timestamp",
        }
        self.assertEqual(set(override_entry.keys()), required_override_keys)
        self.assertEqual(record["override_history"], [])
        self.assertEqual(len(updated_record["override_history"]), 1)
        self.assertEqual(updated_record["gate_outcome"], "GATE_REVIEW")
        self.assertEqual(updated_record["policy_version"], self.policy["policy_version"])

    def test_decide_and_build_record_matches_schema_contract(self) -> None:
        schemas = json.loads((ROOT / "config" / "schemas.json").read_text(encoding="utf-8"))
        decision_schema = schemas["$defs"]["DecisionRecord"]
        allowed_record_keys = set(decision_schema["properties"].keys())
        required_fields = set(decision_schema["required"])
        allowed_input_keys = set(decision_schema["properties"]["inputs"]["properties"].keys())

        decision_input = next(
            c["decision_input"] for c in self.cases if c["id"] == "fresh_quorum_red_advisory"
        )
        record = decide_and_build_record(
            self.policy,
            decision_input,
            decision_id="dec-20261219-002",
            timestamp="2026-12-19T04:02:00Z",
            idempotency_key="idem-del-jai-001",
        )

        self.assertTrue(required_fields.issubset(record.keys()))
        self.assertTrue(set(record.keys()).issubset(allowed_record_keys))
        self.assertTrue(set(record["inputs"].keys()).issubset(allowed_input_keys))
        self.assertEqual(record["decision_id"], "dec-20261219-002")
        self.assertEqual(record["idempotency_key"], "idem-del-jai-001")
        self.assertEqual(record["policy_version"], self.policy["policy_version"])
        self.assertNotIn("policy_version", record["inputs"])
        self.assertEqual(record["gate_outcome"], "AUTO_FIRE")
        self.assertEqual(record["override_history"], [])
        self.assertEqual(record["timestamp"], "2026-12-19T04:02:00Z")
        self.assertEqual(record["inputs"], decision_input)
        self.assertIsNot(record["inputs"], decision_input)

        # When idempotency_key is omitted, the key is excluded rather than set to None.
        record_no_idem = decide_and_build_record(
            self.policy,
            decision_input,
            decision_id="dec-20261219-003",
            timestamp="2026-12-19T04:02:05Z",
        )
        self.assertNotIn("idempotency_key", record_no_idem)
        self.assertTrue(set(record_no_idem.keys()).issubset(allowed_record_keys))

    def test_append_override_validates_schema_and_immutability(self) -> None:
        decision_input = next(
            c["decision_input"] for c in self.cases if c["id"] == "conflicting_sources"
        )
        record = decide_and_build_record(
            self.policy,
            decision_input,
            decision_id="dec-20261219-004",
            timestamp="2026-12-19T04:10:00Z",
        )
        original_snapshot = copy.deepcopy(record)

        entry1 = {
            "actor_id": "dispatcher-01",
            "previous_outcome": "GATE_REVIEW",
            "new_outcome": "AUTO_FIRE",
            "reason": "Confirmed dense fog on CCTV.",
            "timestamp": "2026-12-19T04:11:00Z",
        }
        after1 = append_override(record, entry1)
        self.assertEqual(record, original_snapshot)
        self.assertEqual(len(after1["override_history"]), 1)
        self.assertEqual(after1["gate_outcome"], "GATE_REVIEW")

        # Mutating caller's entry dict after append must not affect stored record.
        entry1["reason"] = "tampered"
        self.assertEqual(after1["override_history"][0]["reason"], "Confirmed dense fog on CCTV.")

        # Reject extra disallowed field (additionalProperties: false).
        with self.assertRaises(ValueError):
            append_override(
                after1,
                {
                    "actor_id": "dispatcher-02",
                    "previous_outcome": "AUTO_FIRE",
                    "new_outcome": "GATE_REVIEW",
                    "reason": "Extra field check.",
                    "timestamp": "2026-12-19T04:12:00Z",
                    "extra_field": "nope",
                },
            )

        # Reject mismatched previous_outcome chain.
        with self.assertRaises(ValueError):
            append_override(
                after1,
                {
                    "actor_id": "dispatcher-02",
                    "previous_outcome": "GATE_REVIEW",
                    "new_outcome": "BLOCK_AI",
                    "reason": "Wrong previous_outcome.",
                    "timestamp": "2026-12-19T04:12:00Z",
                },
            )

        # Reject invalid timestamp format.
        with self.assertRaises(ValueError):
            append_override(
                after1,
                {
                    "actor_id": "dispatcher-02",
                    "previous_outcome": "AUTO_FIRE",
                    "new_outcome": "GATE_REVIEW",
                    "reason": "Bad timestamp.",
                    "timestamp": "not-a-timestamp",
                },
            )

        # Valid chained override preserves past entry untouched.
        entry2 = {
            "actor_id": "dispatcher-02",
            "previous_outcome": "AUTO_FIRE",
            "new_outcome": "GATE_REVIEW",
            "reason": "Re-checking visibility.",
            "timestamp": "2026-12-19T04:12:00Z",
        }
        after2 = append_override(after1, entry2)
        self.assertEqual(len(after2["override_history"]), 2)
        self.assertEqual(after2["override_history"][0], after1["override_history"][0])
        self.assertEqual(after2["gate_outcome"], "GATE_REVIEW")


if __name__ == "__main__":
    unittest.main()
