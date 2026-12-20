import { LLM_FORBIDDEN_ACTIONS } from "./data/fixtures";

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");

export const IS_LIVE_API = Boolean(API_BASE_URL);

export function getEffectiveOutcome(record) {
  const history = Array.isArray(record?.override_history)
    ? record.override_history.filter((entry) => entry && typeof entry === "object")
    : [];
  const latest = history.length > 0 ? history[history.length - 1] : null;
  return latest?.new_outcome || record?.gate_outcome;
}

export function canApproveSns(record) {
  const llmAction = record?.inputs?.llm_requested_action;
  return record?.gate_outcome !== "BLOCK_AI" && !LLM_FORBIDDEN_ACTIONS.has(llmAction);
}

export async function fetchDecision(idempotencyKey) {
  if (!IS_LIVE_API) {
    return null;
  }
  const res = await fetch(
    `${API_BASE_URL}/decisions/${encodeURIComponent(idempotencyKey)}`,
    { method: "GET" }
  );
  if (res.status !== 200) {
    throw new Error(`Read-back failed (${res.status})`);
  }
  const data = await res.json();
  return data.record || data;
}

/**
 * Submit an immutable OverrideEntry to POST /overrides when VITE_API_BASE_URL is set.
 * Never falls back to local state in Live API mode.
 */
export async function submitOverride({ record, actorId, newOutcome, reason }) {
  const overrideId = `ov-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const previousOutcome = getEffectiveOutcome(record);
  const timestamp = new Date().toISOString();

  if (IS_LIVE_API) {
    const res = await fetch(`${API_BASE_URL}/overrides`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idempotency_key: record.idempotency_key,
        override_id: overrideId,
        actor_id: actorId,
        new_outcome: newOutcome,
        reason,
      }),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Override request failed (${res.status})`);
    }

    const data = await res.json();
    if (!data || typeof data.record !== "object" || data.record === null) {
      throw new Error("Live API returned an invalid override response (missing record).");
    }

    // Demo-proof read-back: attempt to re-fetch authoritative state after write.
    let verifiedRecord = data.record;
    let readBackVerified = false;
    let readBackWarning = null;
    try {
      const fresh = await fetchDecision(record.idempotency_key);
      if (fresh && typeof fresh === "object" && fresh.decision_id) {
        verifiedRecord = fresh;
        readBackVerified = true;
      } else {
        readBackWarning = "GET read-back returned no valid record; showing POST response.";
      }
    } catch (err) {
      // Keep DynamoDB ALL_NEW record returned by POST /overrides when GET route is unavailable.
      readBackWarning = err?.message
        ? `${err.message}; showing POST response.`
        : "GET read-back unavailable; showing POST response.";
    }

    return {
      deduplicated: Boolean(data.deduplicated),
      record: verifiedRecord,
      sns_published: Boolean(data.sns_published),
      sns_message_id: data.sns_message_id || null,
      read_back_verified: readBackVerified,
      read_back_warning: readBackWarning,
    };
  }

  const entry = {
    actor_id: actorId,
    previous_outcome: previousOutcome,
    new_outcome: newOutcome,
    reason,
    timestamp,
  };

  const updatedRecord = {
    ...record,
    override_history: [
      ...(Array.isArray(record.override_history) ? record.override_history : []),
      entry,
    ],
  };

  const snsPublished = newOutcome === "AUTO_FIRE" && canApproveSns(record);
  return {
    deduplicated: false,
    record: updatedRecord,
    sns_published: snsPublished,
    sns_message_id: snsPublished ? `mock-sns-${overrideId}` : null,
    read_back_verified: false,
  };
}
