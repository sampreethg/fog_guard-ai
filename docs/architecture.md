# FogGuard AI — Architecture

> Reflects the current repository implementation (`template.yaml`, `config/`, `src/`, `frontend/`).
> Note: Amazon Bedrock integration listed under Person 2 in `README.md` is not yet wired into `src/`.

## System Overview

```mermaid
flowchart LR
    UI["Frontend UI (React + Vite)<br/>frontend/src/api.js"]
    API["API Gateway HTTP API<br/>FogGuardApi ($default)"]
    L_DEC["DecisionsFunction<br/>POST /decisions<br/>src.handler.decisions_handler"]
    L_GET["GetDecisionFunction<br/>GET /decisions/{idempotency_key}<br/>src.handler.get_decision_handler"]
    L_OVR["OverridesFunction<br/>POST /overrides<br/>src.handler.overrides_handler"]
    GATE["Deterministic Gate & Service<br/>src/gate.py + src/service.py"]
    POLICY["Policy & Schemas<br/>config/autofire_policy.json (v1.1.0)<br/>config/schemas.json"]
    DDB[("DynamoDB<br/>DecisionsTable<br/>PK: idempotency_key")]
    S3[("S3<br/>ReplayBucket<br/>raw-payloads/*.json")]
    SNS(["SNS<br/>DispatchAlertsTopic"])

    UI -->|"POST /decisions"| API
    UI -->|"GET /decisions/{key}"| API
    UI -->|"POST /overrides"| API
    API --> L_DEC
    API --> L_GET
    API --> L_OVR
    L_DEC --> GATE
    L_OVR --> GATE
    GATE --> POLICY
    L_DEC -->|"GetItem, PutItem (conditional)"| DDB
    L_DEC -->|"PutObject (raw payload)"| S3
    L_GET -->|"GetItem (read-only)"| DDB
    L_OVR -->|"GetItem, UpdateItem (append-only)"| DDB
    L_OVR -->|"Publish (approved non-BLOCK_AI only)"| SNS
```

## Least-Privilege IAM Boundaries

| Lambda Function | Route | DynamoDB | S3 | SNS |
| --- | --- | --- | --- | --- |
| `DecisionsFunction` | `POST /decisions` | `GetItem`, `PutItem` | `PutObject` (`raw-payloads/*`) | **None** |
| `GetDecisionFunction` | `GET /decisions/{idempotency_key}` | `GetItem` | None | None |
| `OverridesFunction` | `POST /overrides` | `GetItem`, `UpdateItem` | None | `Publish` (`DispatchAlertsTopic` only) |

## Policy & Safety Guardrails (`config/autofire_policy.json` v1.1.0)

- **Evaluation order**: `BLOCK_AI` -> `GATE_REVIEW` -> `AUTO_FIRE` (fail closed).
- **LLM auto-SNS**: Always `allow_llm_auto_sns: false`.
- **Forbidden LLM actions**: `sns_broadcast`, `clear_warning`, `downgrade_red_warning`.
- **Freshness TTL**: `900` seconds (`report_age_seconds > 900` routes to `GATE_REVIEW`).
- **Conflict quorum**: `min_agreeing_sources: 2`, `block_on_conflict: true`.
- **Immutable replay record**: Persists `inputs`, `policy_version`, `gate_outcome`, `trigger_reasons`, `override_history`, and `timestamp`.

## Local Modes

- **Unit tests (stdlib only)**: `python -m unittest discover -s tests -v`
- **Frontend mock mode**: leave `VITE_API_BASE_URL` unset in `frontend/.env` and run `npm run dev` inside `frontend/`.
- **Frontend live API mode**: copy `frontend/.env.example` to `frontend/.env`, set `VITE_API_BASE_URL` to the deployed `ApiUrl` output, and ensure `CORS_ALLOW_ORIGIN` / `CorsConfiguration.AllowOrigins` in `template.yaml` includes the frontend origin.
