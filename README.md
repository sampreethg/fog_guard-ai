# FogGuard AI

**Auditable Winter Corridor & Connection-Risk Copilot** — built for **WeMakeDevs Winter Hacks**.

FogGuard AI enforces deterministic safety policies **outside** any LLM prompt before winter fog advisories or dispatch alerts can proceed. Untrusted actions requested by an AI model can never auto-fire SNS broadcasts or clear/downgrade an active `RED` fog warning, and every decision persists an immutable replay record with append-only human override history.

---

## Problem Statement

During dense winter fog events, highway dispatchers rely on automated monitoring across multiple weather and sensor feeds. Allowing an LLM or unguarded automation to directly broadcast public alerts or clear active `RED` warnings creates unacceptable safety risks when:

- **Sensor data is stale** (older than the freshness TTL of 15 minutes / 900 seconds).
- **Sources disagree** or lack minimum agreeing quorum.
- **An LLM proposes a restricted action** (`sns_broadcast`, `clear_warning`, or `downgrade_red_warning`).
- **Operators need accountability** for who overrode a decision, when, and why.

FogGuard AI solves this with a fail-closed, policy-driven decision gate backed by serverless AWS primitives and a plain-English operator console.

---

## Key Features

- **Deterministic Policy Gate (`src/gate.py`, `config/autofire_policy.json` v`1.1.0`)**
  - Evaluates in strict fail-closed order: `BLOCK_AI` → `GATE_REVIEW` → `AUTO_FIRE`.
  - Always returns `allow_llm_auto_sns: false`.
  - Blocks (`BLOCK_AI`) missing/invalid `policy_version`, missing/invalid inputs, unknown actions, and any `llm_requested_action` in `actions.llm_forbidden` (`sns_broadcast`, `clear_warning`, `downgrade_red_warning`).
  - Routes to `GATE_REVIEW` when `report_age_seconds > 900` (15 min), `source_conflict_detected` is `true` (with `block_on_conflict: true`), `agreeing_sources < 2`, or `action` is in `actions.human_review_required`.
  - Permits `AUTO_FIRE` only for `advisory_alert` and `corridor_status_update` when fresh, conflict-free, and meeting quorum.

- **Immutable Replay & Append-Only Override History (`src/service.py`, `config/schemas.json`)**
  - `decide_and_build_record` constructs a schema-aligned `DecisionRecord` containing `decision_id`, `idempotency_key`, `inputs`, `policy_version`, `gate_outcome`, `trigger_reasons`, `override_history`, and UTC `timestamp`.
  - `append_override` validates every `OverrideEntry` against `config/schemas.json` (`$defs.OverrideEntry`), enforces outcome chain continuity (`previous_outcome` must match the current effective outcome), and returns a deep-copied record without mutating original decision fields or prior overrides.

- **Idempotency & Least-Privilege AWS Backend (`src/handler.py`, `template.yaml`)**
  - `POST /decisions` (`DecisionsFunction`): validates `idempotency_key` against `[A-Za-z0-9][A-Za-z0-9._-]{0,255}` (rejecting `..`), enforces conditional DynamoDB writes (`attribute_not_exists(idempotency_key)`) with race-condition handling, and archives the raw request payload to S3 (`raw-payloads/{idempotency_key}.json`, returning a non-fatal `s3_snapshot_failed` warning if S3 fails). **No `sns:Publish` permission.**
  - `GET /decisions/{idempotency_key}` (`GetDecisionFunction`): read-only `dynamodb:GetItem` lookup for authoritative state.
  - `POST /overrides` (`OverridesFunction`): atomically appends overrides via DynamoDB `list_append`, deduplicates retried `override_id` values via internal `applied_override_ids` (stripped from API responses), and applies defense-in-depth before calling SNS (`new_outcome == "AUTO_FIRE"`, original `gate_outcome != "BLOCK_AI"`, and `llm_requested_action` not in `llm_forbidden`).

- **Read-Back Verification (`frontend/src/api.js`, `frontend/src/components/ReplayDrawer.jsx`)**
  - When `VITE_API_BASE_URL` is configured (Live API mode), submitting an override calls `POST /overrides` and immediately performs a `GET /decisions/{idempotency_key}` read-back to display `Saved & Confirmed` (or `Could Not Re-Verify` with a warning while keeping the DynamoDB `ALL_NEW` response).

- **Fail-Closed CORS (`src/handler.py`, `template.yaml`)**
  - `CORS_ALLOW_ORIGIN` defines an explicit comma-separated origin allowlist. Matching request origins are echoed in `Access-Control-Allow-Origin` with `Vary: Origin`; if `CORS_ALLOW_ORIGIN` is empty, no `Access-Control-Allow-Origin` header is emitted.

- **Plain-English Operator UI (`frontend/`)**
  - React 18 + Vite 5 dashboard featuring a KPI strip, status/staleness filters (`All Corridors`, `AI Blocked (Needs Human)`, `Needs Review`, `Auto-Alert Ready`, `Old Data (>15 min)`), corridor search, visibility/quorum/conflict badges, and a **Sample Data** / **Live API** indicator.
  - Slide-over Replay drawer with plain-English labels (`frontend/src/labels.js`), stale-data acknowledgement checkbox required before approving old or unknown-age feeds, **Approve** / **Override** / **Rollback** controls, and a collapsed **`Technical Details (for Auditors)`** `<details>` section exposing `decision_id`, `idempotency_key`, `policy_version`, `gate_outcome`, `effective_outcome`, `report_age_seconds`, `inputs.action`, `inputs.llm_requested_action`, `trigger_reasons`, `override_history`, and `sns_message_id`.

---

## Architecture

```mermaid
flowchart LR
    UI["Frontend UI (React + Vite)<br/>frontend/src/App.jsx & api.js"]
    API["API Gateway HTTP API<br/>FogGuardApi ($default)"]
    L_DEC["DecisionsFunction<br/>POST /decisions<br/>src.handler.decisions_handler"]
    L_GET["GetDecisionFunction<br/>GET /decisions/{idempotency_key}<br/>src.handler.get_decision_handler"]
    L_OVR["OverridesFunction<br/>POST /overrides<br/>src.handler.overrides_handler"]
    GATE["Deterministic Gate & Service<br/>src/gate.py + src/service.py"]
    POLICY["Policy & Schemas<br/>config/autofire_policy.json (v1.1.0)<br/>config/schemas.json"]
    DDB[("DynamoDB<br/>DecisionsTable<br/>PK: idempotency_key")]
    S3[("S3<br/>ReplayBucket<br/>raw-payloads/*.json")]
    SNS(["SNS (Gated)<br/>DispatchAlertsTopic"])

    UI -->|"POST /decisions"| API
    UI -->|"GET /decisions/{key} (read-back)"| API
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
    L_OVR -->|"Publish (non-BLOCK_AI & approved only)"| SNS
```

### Least-Privilege IAM Permissions (`template.yaml`)

| Lambda Function | HTTP Route | DynamoDB | S3 | SNS |
| --- | --- | --- | --- | --- |
| `DecisionsFunction` | `POST /decisions` | `GetItem`, `PutItem` | `PutObject` (`raw-payloads/*`) | **None** |
| `GetDecisionFunction` | `GET /decisions/{idempotency_key}` | `GetItem` | None | None |
| `OverridesFunction` | `POST /overrides` | `GetItem`, `UpdateItem` | None | `Publish` (`DispatchAlertsTopic` only) |

---

## Team Roles

| Role | Member Name | Responsibilities |
| --- | --- | --- |
| **Person 1 — Cloud & AWS** | Sasitharan K | API Gateway, Lambda, DynamoDB, S3, SNS, SAM deployment & CORS. |
| **Person 2 — AI & Gate Logic** | Sampreeth G | Deterministic policy gate, schemas, replay/override service, unit & regression tests. |
| **Person 3 — Frontend UI** | Tarunika Rajagopal | Corridor cards, freshness badges, plain-English UI, Replay drawer, override controls. |
| **Person 4 — Demo, Repo & Checks** | Sanjay Dhurson V | Architecture diagram, README, test logs, < 3 min YouTube demo video. |

---

## Live Links

- **GitHub Repository**: https://github.com/sampreethg/fog_guard-ai
- **Deployed API (`ApiUrl`)**: _TBD — replace with SAM stack `ApiUrl` output after `sam deploy`_
- **Demo Video (< 3 min YouTube)**: _TBD — add YouTube link before submission_

---

## Repository Structure

```text
.
├── AGENTS.md                        # Project safety guardrails
├── README.md                        # Project overview, architecture, setup & disclosure
├── template.yaml                    # AWS SAM template (HTTP API, 3 Lambdas, DynamoDB, S3, SNS)
├── config/
│   ├── autofire_policy.json         # Deterministic policy rules (v1.1.0, 900s TTL, quorum 2)
│   └── schemas.json                 # JSON Schemas (DecisionRecord, OverrideEntry, CorridorState)
├── src/
│   ├── gate.py                      # Deterministic evaluate_gate() outside any LLM prompt
│   ├── service.py                   # decide_and_build_record() & schema-validated append_override()
│   └── handler.py                   # AWS Lambda handlers for /decisions, /decisions/{key}, /overrides
├── tests/
│   ├── fixtures/gate_cases.json     # Deterministic policy regression fixtures
│   ├── test_gate.py                 # Gate & override immutability tests
│   └── test_handler.py              # Handler tests (idempotency, races, S3 warning, SNS guard, CORS)
└── frontend/
    ├── index.html
    ├── package.json
    ├── vite.config.js               # Dev server configured on port 5173
    └── src/
        ├── api.js                   # Mock mode fallback + live API calls & read-back verification
        ├── App.jsx                  # Corridor dashboard, KPI strip, filters & search
        ├── labels.js                # Plain-English status, staleness & trigger-reason formatters
        ├── styles.css
        ├── components/ReplayDrawer.jsx
        └── data/fixtures.js         # Sample corridor decision fixtures
```

---

## Local Development, Testing & Deployment

### 1. Run Unit & Regression Tests

Pure Python standard library — no AWS account or `boto3` install required locally (`src/handler.py` falls back cleanly for unit tests):

```bash
python -m unittest discover -s tests -v
```

### 2. Build & Deploy Backend with AWS SAM

Prerequisites: AWS CLI configured with deployment permissions and AWS SAM CLI installed.

```bash
sam validate --lint
sam build
sam deploy --guided
```

`sam deploy` prints these stack outputs: `ApiUrl`, `DecisionsTableName`, `ReplayBucketName`, and `DispatchAlertsTopicArn`.

> **CORS Sync Note (`template.yaml`)**: Both `Globals.Function.Environment.Variables.CORS_ALLOW_ORIGIN` and `FogGuardApi.Properties.CorsConfiguration.AllowOrigins` currently allow `http://localhost:5173` and `http://127.0.0.1:5173`. If you host the frontend on any non-localhost origin, update **both** values in `template.yaml` so API Gateway and Lambda CORS headers stay aligned.

### 3. Build, Preview & Run Frontend

Prerequisites: Node.js and npm.

```bash
cd frontend
npm ci
```

- **Sample Data (mock) mode** (default when `VITE_API_BASE_URL` is unset):
  ```bash
  npm run dev
  ```
- **Live API mode**: set `VITE_API_BASE_URL` to your deployed SAM `ApiUrl` (without a trailing slash):
  ```bash
  # Bash / macOS / Linux
  VITE_API_BASE_URL="https://<api-id>.execute-api.<region>.amazonaws.com" npm run build
  npm run preview
  ```
  ```powershell
  # Windows PowerShell
  $env:VITE_API_BASE_URL="https://<api-id>.execute-api.<region>.amazonaws.com"
  npm run build
  npm run preview
  ```

---

## Model-Agnostic Design & AI-Tool Disclosure

- **Runtime model-agnosticism (no live LLM wired in `src/`)**: There are **no** live Amazon Bedrock or external LLM API calls in the current `src/` runtime. Instead, FogGuard AI treats `inputs.llm_requested_action` strictly as **untrusted input** to the deterministic gate (`src/gate.py`), so any upstream model (e.g., Bedrock, Gemini, OpenAI, or rule-based classifier) can be plugged in behind the same `DecisionInput` schema without changing safety enforcement.
- **Build-time AI-tool disclosure**: During development, the team used **Google Antigravity** and **Gemini** to assist with code authoring, fixture tests, documentation, and review. All policy rules, safety guardrails, IAM boundaries, and unit tests are deterministic, inspectable, and verified in this repository.
