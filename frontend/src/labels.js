import { FRESHNESS_TTL_SECONDS } from "./data/fixtures.js";

const OUTCOME_LABELS = {
  BLOCK_AI: "AI Blocked (Needs Human)",
  GATE_REVIEW: "Needs Review",
  AUTO_FIRE: "Auto-Alert Ready",
};

const ACTION_LABELS = {
  advisory_alert: "Weather Advisory Alert",
  corridor_status_update: "Corridor Status Update",
  sns_broadcast: "Public Alert Broadcast",
  clear_warning: "Clear Active Warning",
  downgrade_red_warning: "Downgrade Red Warning",
};

const TRIGGER_REASON_LABELS = {
  "llm_requested_action in actions.llm_forbidden":
    "AI tried to send a restricted alert — blocked for safety.",
  source_conflict_detected: "Sensors and reports do not match — waiting for check.",
  "agreeing_sources < conflict_quorum.min_agreeing_sources":
    "Not enough matching reports yet — needs a second check.",
  "action in actions.human_review_required":
    "This action requires a human check before sending.",
  unknown_llm_requested_action:
    "AI requested an unrecognized action — blocked for safety.",
  unknown_action: "Unrecognized action — blocked for safety.",
  missing_policy_version: "Safety policy version is missing — blocked for safety.",
  missing_or_invalid_inputs:
    "Required report data is missing or invalid — blocked for safety.",
};

export function formatOutcome(outcome) {
  if (typeof outcome === "string" && Object.prototype.hasOwnProperty.call(OUTCOME_LABELS, outcome)) {
    return OUTCOME_LABELS[outcome];
  }
  return "Unknown";
}

export function formatAction(action) {
  if (!action) return "None";
  if (typeof action === "string" && Object.prototype.hasOwnProperty.call(ACTION_LABELS, action)) {
    return ACTION_LABELS[action];
  }
  return "Other action (see Technical Details)";
}

export function getLatestOverride(record) {
  const history = Array.isArray(record?.override_history)
    ? record.override_history.filter((entry) => entry && typeof entry === "object")
    : [];
  return history.length > 0 ? history[history.length - 1] : null;
}

export function isHumanApprovedOverride(record, effectiveOutcome) {
  const latest = getLatestOverride(record);
  return Boolean(
    latest &&
    effectiveOutcome === "AUTO_FIRE" &&
    latest.new_outcome === "AUTO_FIRE" &&
    record?.gate_outcome !== "AUTO_FIRE"
  );
}

export function formatEffectiveOutcomeLabel(record, effectiveOutcome) {
  if (isHumanApprovedOverride(record, effectiveOutcome)) {
    return "Approved by Human";
  }
  return formatOutcome(effectiveOutcome);
}

export function formatTtlMinutes(ttlSeconds = FRESHNESS_TTL_SECONDS) {
  return Math.round(ttlSeconds / 60);
}

export function getValidReportAge(state) {
  const age = state?.report_age_seconds;
  return typeof age === "number" && Number.isFinite(age) && age >= 0 ? age : null;
}

export function formatAgeBadge(reportAge, ttlSeconds = FRESHNESS_TTL_SECONDS) {
  if (reportAge === null) {
    return { isStale: true, label: "Data age unknown", rawTag: "age missing" };
  }
  if (reportAge > ttlSeconds) {
    const minutes = Math.ceil(reportAge / 60);
    return {
      isStale: true,
      label: `Data is ${minutes} min old`,
      rawTag: `${reportAge}s > ${ttlSeconds}s`,
    };
  }
  if (reportAge === 0) {
    return { isStale: false, label: "Updated just now", rawTag: "0s" };
  }
  if (reportAge < 60) {
    return { isStale: false, label: `Updated ${reportAge} sec ago`, rawTag: `${reportAge}s` };
  }
  const minutes = Math.round(reportAge / 60);
  return { isStale: false, label: `Updated ${minutes} min ago`, rawTag: `${reportAge}s` };
}

export function formatVisibility(meters) {
  if (typeof meters !== "number" || !Number.isFinite(meters) || meters < 0) {
    return "Visibility unknown";
  }
  if (meters < 100) return `${meters} m Visibility (Dense Fog)`;
  if (meters < 200) return `${meters} m Visibility (Moderate Fog)`;
  if (meters < 500) return `${meters} m Visibility (Light Fog)`;
  return `${meters} m Visibility (Clear)`;
}

export function formatReportsChecked(count) {
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0) {
    return "Reports pending";
  }
  return count === 1 ? "1 Report Checked" : `${count} Reports Checked`;
}

export function formatTriggerReason(reason) {
  if (typeof reason !== "string" || !reason.trim()) {
    return "Additional safety rule triggered (see Technical Details).";
  }
  if (Object.prototype.hasOwnProperty.call(TRIGGER_REASON_LABELS, reason)) {
    return TRIGGER_REASON_LABELS[reason];
  }
  const ageMatch = reason.match(/^report_age_seconds\s*>\s*(\d+)$/);
  if (ageMatch) {
    const seconds = Number(ageMatch[1]);
    const limitText = seconds % 60 === 0 ? `${seconds / 60} minutes` : `${seconds} seconds`;
    return `Report is older than ${limitText} — verify before alerting.`;
  }
  return "Additional safety rule triggered (see Technical Details).";
}
