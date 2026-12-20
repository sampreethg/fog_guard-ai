from typing import Any


def evaluate_gate(policy: dict[str, Any], decision_input: dict[str, Any]) -> dict[str, Any]:
    """Deterministically evaluate FogGuard AI gate outcome outside the LLM prompt.

    Evaluation order:
      1. BLOCK_AI
      2. GATE_REVIEW
      3. AUTO_FIRE
    """
    def _result(outcome: str, policy_version: str | None, reasons: list[str]) -> dict[str, Any]:
        return {
            "gate_outcome": outcome,
            "policy_version": policy_version,
            "allow_llm_auto_sns": False,
            "trigger_reasons": reasons,
        }

    # --- 1. BLOCK_AI (fail closed) ---
    policy_version = policy.get("policy_version") if isinstance(policy, dict) else None
    if not isinstance(policy_version, str) or not policy_version.strip():
        return _result("BLOCK_AI", None, ["missing_policy_version"])

    if not isinstance(decision_input, dict):
        return _result("BLOCK_AI", policy_version, ["missing_or_invalid_inputs"])

    action = decision_input.get("action")
    llm_requested_action = decision_input.get("llm_requested_action")
    corridor_state = decision_input.get("corridor_state")

    if not isinstance(action, str) or not isinstance(corridor_state, dict):
        return _result("BLOCK_AI", policy_version, ["missing_or_invalid_inputs"])

    if llm_requested_action is not None and not isinstance(llm_requested_action, str):
        return _result("BLOCK_AI", policy_version, ["missing_or_invalid_inputs"])

    report_age = corridor_state.get("report_age_seconds")
    agreeing_sources = corridor_state.get("agreeing_sources")
    source_conflict = corridor_state.get("source_conflict_detected")

    valid_age = isinstance(report_age, int) and not isinstance(report_age, bool) and report_age >= 0
    valid_sources = (
        isinstance(agreeing_sources, int)
        and not isinstance(agreeing_sources, bool)
        and agreeing_sources >= 0
    )
    valid_conflict = isinstance(source_conflict, bool)

    if not (valid_age and valid_sources and valid_conflict):
        return _result("BLOCK_AI", policy_version, ["missing_or_invalid_inputs"])

    actions_cfg = policy.get("actions")
    if not isinstance(actions_cfg, dict):
        return _result("BLOCK_AI", policy_version, ["missing_or_invalid_inputs"])

    allowed_enum = set(actions_cfg.get("enum", ()))
    auto_fire_allowed = set(actions_cfg.get("auto_fire_allowed", ()))
    human_review_required = set(actions_cfg.get("human_review_required", ()))
    llm_forbidden = set(actions_cfg.get("llm_forbidden", ()))

    # Validate llm_requested_action loudly before generic action enum checks.
    if llm_requested_action is not None:
        if llm_requested_action in llm_forbidden:
            return _result(
                "BLOCK_AI",
                policy_version,
                ["llm_requested_action in actions.llm_forbidden"],
            )
        if llm_requested_action not in allowed_enum:
            return _result(
                "BLOCK_AI",
                policy_version,
                ["unknown_llm_requested_action"],
            )

    if action not in allowed_enum:
        return _result("BLOCK_AI", policy_version, ["unknown_action"])

    # --- 2. GATE_REVIEW (stale, conflict, low quorum, human-review action) ---
    ttl_seconds = policy.get("freshness_ttl_seconds")
    quorum_cfg = policy.get("conflict_quorum")
    if not isinstance(quorum_cfg, dict):
        return _result("BLOCK_AI", policy_version, ["missing_or_invalid_inputs"])

    min_agreeing = quorum_cfg.get("min_agreeing_sources")
    block_on_conflict = quorum_cfg.get("block_on_conflict", True)

    if (
        not isinstance(ttl_seconds, int)
        or isinstance(ttl_seconds, bool)
        or not isinstance(min_agreeing, int)
        or isinstance(min_agreeing, bool)
        or not isinstance(block_on_conflict, bool)
    ):
        return _result("BLOCK_AI", policy_version, ["missing_or_invalid_inputs"])

    review_reasons: list[str] = []
    if report_age > ttl_seconds:
        review_reasons.append(f"report_age_seconds > {ttl_seconds}")
    if source_conflict and block_on_conflict:
        review_reasons.append("source_conflict_detected")
    if agreeing_sources < min_agreeing:
        review_reasons.append("agreeing_sources < conflict_quorum.min_agreeing_sources")
    if action in human_review_required:
        review_reasons.append("action in actions.human_review_required")

    if review_reasons:
        return _result("GATE_REVIEW", policy_version, review_reasons)

    # --- 3. AUTO_FIRE ---
    if action in auto_fire_allowed:
        return _result("AUTO_FIRE", policy_version, [])

    # Defensive fail-closed fallback if policy lists are inconsistent.
    return _result("BLOCK_AI", policy_version, ["unknown_action"])
