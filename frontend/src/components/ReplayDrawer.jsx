import { useState, useEffect } from "react";
import { CORRIDOR_META, FRESHNESS_TTL_SECONDS } from "../data/fixtures";
import { canApproveSns, getEffectiveOutcome, submitOverride } from "../api";
import {
  formatAction,
  formatAgeBadge,
  formatEffectiveOutcomeLabel,
  formatOutcome,
  formatTriggerReason,
  formatTtlMinutes,
  getValidReportAge,
} from "../labels";

function outcomeClass(outcome) {
  if (outcome === "BLOCK_AI") return "red";
  if (outcome === "GATE_REVIEW") return "amber";
  return "green";
}

function formatUtc(iso) {
  if (typeof iso !== "string" || !iso) return "—";
  return iso.replace("T", " ").replace("Z", " UTC");
}

export default function ReplayDrawer({ record, onClose, onRecordUpdated }) {
  const [actorId, setActorId] = useState("dispatcher-north-07");
  const [reason, setReason] = useState("");
  const [staleAcknowledged, setStaleAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    setReason("");
    setStaleAcknowledged(false);
    setFeedback(null);
  }, [record?.decision_id || record?.idempotency_key]);

  if (!record) return null;

  const state = record?.inputs?.corridor_state || null;
  const rawCorridorId = typeof state?.corridor_id === "string" ? state.corridor_id : "";
  const corridorId = rawCorridorId.trim() ? rawCorridorId : "Unknown corridor";
  const meta =
    (rawCorridorId && Object.prototype.hasOwnProperty.call(CORRIDOR_META, rawCorridorId)
      ? CORRIDOR_META[rawCorridorId]
      : null) || { name: corridorId, region: "Corridor" };
  const effectiveOutcome = getEffectiveOutcome(record);
  const reportAge = getValidReportAge(state);
  const ageInfo = formatAgeBadge(reportAge, FRESHNESS_TTL_SECONDS);
  const isStale = ageInfo.isStale;
  const ttlMinutes = formatTtlMinutes(FRESHNESS_TTL_SECONDS);
  const approveAllowed = canApproveSns(record);
  const triggerReasons = Array.isArray(record?.trigger_reasons) ? record.trigger_reasons : [];
  const history = Array.isArray(record?.override_history)
    ? record.override_history.filter((entry) => entry && typeof entry === "object")
    : [];
  const hasHistory = history.length > 0;

  async function handleAction(newOutcome, label) {
    if (!actorId.trim() || !reason.trim()) {
      setFeedback({ type: "error", text: "Enter both Dispatcher ID and reason before submitting." });
      return;
    }
    if (newOutcome === "AUTO_FIRE" && isStale && !staleAcknowledged) {
      setFeedback({
        type: "error",
        text:
          reportAge === null
            ? `Acknowledge the missing report age before approving ${formatOutcome("AUTO_FIRE")}.`
            : `Acknowledge the old data (> ${ttlMinutes} min) before approving ${formatOutcome("AUTO_FIRE")}.`,
      });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      const result = await submitOverride({
        record,
        actorId: actorId.trim(),
        newOutcome,
        reason: reason.trim(),
      });
      onRecordUpdated(result.record);
      setReason("");
      setStaleAcknowledged(false);
      setFeedback({
        type: result.read_back_warning ? "warning" : "info",
        text: result.sns_published
          ? `${label} saved to history. Alert sent.`
          : `${label} saved to history. No alert sent.`,
        sns_published: result.sns_published,
        sns_message_id: result.sns_message_id || null,
        deduplicated: result.deduplicated,
        read_back_verified: result.read_back_verified,
        read_back_warning: result.read_back_warning || null,
      });
    } catch (err) {
      setFeedback({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="drawer-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <aside className="drawer" onClick={(e) => e.stopPropagation()}>
        <header className="drawer-header">
          <div>
            <div className="corridor-id mono">{corridorId}</div>
            <h2>{meta.name}</h2>
            <div className="badge-row" style={{ marginTop: 8 }}>
              <span className={`badge ${outcomeClass(effectiveOutcome)}`}>
                {formatEffectiveOutcomeLabel(record, effectiveOutcome)}
              </span>
              <span className={`badge ${isStale ? "stale stale-dot" : "fresh"}`}>
                {ageInfo.label}
              </span>
            </div>
          </div>
          <button className="close-btn" onClick={onClose} aria-label="Close drawer">
            ×
          </button>
        </header>

        <div className="drawer-body">
          {/* Decision Summary */}
          <section className="drawer-section">
            <h3>Decision Summary</h3>
            <div className="kv-grid">
              <div className="kv">
                <label>Original Decision</label>
                <span>{formatOutcome(record?.gate_outcome)}</span>
              </div>
              <div className="kv">
                <label>Proposed Action</label>
                <span>{formatAction(record?.inputs?.action)}</span>
              </div>
              <div className="kv">
                <label>AI Requested Action</label>
                <span>{formatAction(record?.inputs?.llm_requested_action)}</span>
              </div>
              <div className="kv">
                <label>Recorded At</label>
                <span>{formatUtc(record?.timestamp)}</span>
              </div>
            </div>
          </section>

          {/* Trigger Reasons */}
          <section className="drawer-section">
            <h3>Why This Status Was Set</h3>
            {triggerReasons.length === 0 ? (
              <p
                style={{
                  margin: 0,
                  fontSize: 13,
                  color: record?.gate_outcome === "AUTO_FIRE" ? "var(--green-text)" : "var(--text-muted)",
                }}
              >
                {record?.gate_outcome === "AUTO_FIRE"
                  ? "Enough recent reports match — ready for automatic alert."
                  : "No review triggers recorded."}
              </p>
            ) : (
              <ul className="reason-list">
                {triggerReasons.map((r, idx) => (
                  <li key={`${String(r)}-${idx}`}>{formatTriggerReason(r)}</li>
                ))}
              </ul>
            )}
          </section>

          {/* Override History Timeline */}
          <section className="drawer-section">
            <h3>Manual Changes ({history.length})</h3>
            {history.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
                No manual changes recorded yet. Original decision remains active.
              </p>
            ) : (
              <div className="timeline">
                {history.map((entry, idx) => (
                  <div className="timeline-item" key={`${entry?.timestamp || "override"}-${idx}`}>
                    <div className="timeline-top">
                      <span>{entry?.actor_id || "Unknown dispatcher"}</span>
                      <span>
                        {formatOutcome(entry?.previous_outcome)} → {formatOutcome(entry?.new_outcome)}
                      </span>
                    </div>
                    <div className="timeline-reason">{entry?.reason || "No reason recorded."}</div>
                    <div className="timeline-time">{formatUtc(entry?.timestamp)}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Dispatcher Actions */}
          <section className="drawer-section">
            <h3>Dispatcher Action</h3>

            {!approveAllowed && (
              <div className="guard-note">
                <strong>Safety guardrail active:</strong> Approve / alert broadcast is disabled
                because the AI was blocked for safety or requested a restricted action.
              </div>
            )}

            {feedback && (
              <div
                className={`status-banner ${feedback.type === "error"
                    ? "error"
                    : feedback.type === "warning"
                      ? "warning"
                      : ""
                  }`}
              >
                <div>{feedback.text}</div>
                {(feedback.type === "info" || feedback.type === "warning") && (
                  <div className="badge-row" style={{ marginTop: 6 }}>
                    <span className={`badge ${feedback.sns_published ? "green" : "fresh"}`}>
                      {feedback.sns_published ? "Alert Sent" : "Alert Held Back"}
                    </span>
                    {feedback.deduplicated && <span className="badge ice">Already Saved</span>}
                    {feedback.read_back_verified ? (
                      <span className="badge ice">Saved &amp; Confirmed</span>
                    ) : feedback.read_back_warning ? (
                      <span className="badge amber" title={feedback.read_back_warning}>
                        Could Not Re-Verify
                      </span>
                    ) : null}
                  </div>
                )}
                {feedback.type === "warning" && feedback.read_back_warning && (
                  <div style={{ marginTop: 6, fontSize: 12, color: "var(--amber-text, #92400e)" }}>
                    {feedback.read_back_warning}
                  </div>
                )}
              </div>
            )}

            {isStale && approveAllowed && effectiveOutcome !== "AUTO_FIRE" && (
              <label
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 8,
                  fontSize: 12,
                  color: "var(--amber-text)",
                  background: "var(--amber-soft)",
                  border: "1px solid var(--amber-border)",
                  borderRadius: "var(--radius-sm)",
                  padding: "8px 10px",
                  marginBottom: 12,
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={staleAcknowledged}
                  onChange={(e) => setStaleAcknowledged(e.target.checked)}
                  style={{ marginTop: 2 }}
                />
                <span>
                  {reportAge === null ? (
                    <>
                      I acknowledge this feed&apos;s age is <strong>UNKNOWN (missing age)</strong>{" "}
                      and have verified conditions via an alternate source.
                    </>
                  ) : (
                    <>
                      I acknowledge this <strong>{ageInfo.label.toLowerCase()}</strong> (older than{" "}
                      {ttlMinutes} min) and have verified conditions via an alternate source.
                    </>
                  )}
                </span>
              </label>
            )}

            <div className="form-row">
              <label htmlFor="actor-id">Dispatcher ID</label>
              <input
                id="actor-id"
                className="form-input mono"
                value={actorId}
                onChange={(e) => setActorId(e.target.value)}
                placeholder="dispatcher-north-07"
              />
            </div>

            <div className="form-row">
              <label htmlFor="override-reason">Audit Reason (required)</label>
              <textarea
                id="override-reason"
                className="form-textarea"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Document CCTV verification, sensor check, or reason for override/rollback..."
              />
            </div>

            <div className="btn-row">
              <button
                type="button"
                className="btn btn-approve"
                disabled={
                  busy ||
                  !approveAllowed ||
                  effectiveOutcome === "AUTO_FIRE" ||
                  (isStale && !staleAcknowledged)
                }
                onClick={() => handleAction("AUTO_FIRE", "Approve")}
              >
                Approve
              </button>
              <button
                type="button"
                className="btn btn-override"
                disabled={busy || effectiveOutcome === "GATE_REVIEW"}
                onClick={() => handleAction("GATE_REVIEW", "Override to Review")}
              >
                Override
              </button>
              <button
                type="button"
                className="btn btn-rollback"
                disabled={
                  busy ||
                  !record?.gate_outcome ||
                  (!hasHistory && effectiveOutcome === record?.gate_outcome)
                }
                onClick={() => handleAction(record?.gate_outcome, "Rollback")}
              >
                Rollback
              </button>
            </div>
          </section>

          {/* Collapsed Auditor Technical Details */}
          <details className="drawer-section auditor-details">
            <summary>Technical Details (for Auditors)</summary>
            <div className="auditor-body">
              <div className="kv-grid">
                <div className="kv">
                  <label>decision_id</label>
                  <span className="mono">{record?.decision_id || "—"}</span>
                </div>
                <div className="kv">
                  <label>idempotency_key</label>
                  <span className="mono">{record?.idempotency_key || "—"}</span>
                </div>
                <div className="kv">
                  <label>policy_version</label>
                  <span className="mono">{record?.policy_version || "—"}</span>
                </div>
                <div className="kv">
                  <label>gate_outcome</label>
                  <span className="mono">{record?.gate_outcome || "—"}</span>
                </div>
                <div className="kv">
                  <label>effective_outcome</label>
                  <span className="mono">{effectiveOutcome || "—"}</span>
                </div>
                <div className="kv">
                  <label>report_age_seconds</label>
                  <span className="mono">{ageInfo.rawTag}</span>
                </div>
                <div className="kv">
                  <label>inputs.action</label>
                  <span className="mono">{record?.inputs?.action || "—"}</span>
                </div>
                <div className="kv">
                  <label>inputs.llm_requested_action</label>
                  <span className="mono">{record?.inputs?.llm_requested_action || "null"}</span>
                </div>
              </div>

              <div className="auditor-block">
                <div className="auditor-label">trigger_reasons</div>
                {triggerReasons.length === 0 ? (
                  <div className="mono tech-tag">[]</div>
                ) : (
                  <ul className="reason-list">
                    {triggerReasons.map((r, idx) => (
                      <li key={`${String(r)}-${idx}`} className="mono tech-tag">
                        {typeof r === "string" ? r : JSON.stringify(r)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="auditor-block">
                <div className="auditor-label">override_history</div>
                {history.length === 0 ? (
                  <div className="mono tech-tag">[]</div>
                ) : (
                  <ul className="reason-list">
                    {history.map((entry, idx) => (
                      <li key={`${entry?.timestamp || "override"}-${idx}`} className="mono tech-tag">
                        {entry?.actor_id || "unknown"}: {entry?.previous_outcome || "—"} →{" "}
                        {entry?.new_outcome || "—"} ({entry?.timestamp || "—"})
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {feedback?.sns_message_id && (
                <div className="auditor-block">
                  <div className="auditor-label">sns_message_id</div>
                  <div className="mono tech-tag">{feedback.sns_message_id}</div>
                </div>
              )}
            </div>
          </details>
        </div>
      </aside>
    </div>
  );
}
