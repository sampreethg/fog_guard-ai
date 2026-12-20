# FogGuard AI — Agent Guardrails
- Project: Auditable Winter Corridor & Connection-Risk Copilot for WeMakeDevs Winter Hacks (AWS-backed).
- Never allow an LLM to auto-fire SNS broadcasts or clear/downgrade an active RED fog warning.
- Always enforce config/autofire_policy.json outside the prompt (freshness TTL, conflict quorum, policy_version).
- Every decision must persist an immutable replay record (inputs, policy_version, gate_outcome, override_history).
- Never commit secrets, API keys, or .env files; keep IAM permissions least-privilege per Lambda.
- Prefer small, testable diffs + fixture tests over new abstractions.