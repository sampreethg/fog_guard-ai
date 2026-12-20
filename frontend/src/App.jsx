import { useMemo, useState } from "react";
import {
  CORRIDOR_META,
  FRESHNESS_TTL_SECONDS,
  INITIAL_DECISIONS,
  POLICY_VERSION,
} from "./data/fixtures";
import { IS_LIVE_API, getEffectiveOutcome } from "./api";
import {
  formatAgeBadge,
  formatEffectiveOutcomeLabel,
  formatReportsChecked,
  formatTriggerReason,
  formatTtlMinutes,
  formatVisibility,
  getLatestOverride,
  getValidReportAge,
  isHumanApprovedOverride,
} from "./labels";
import ReplayDrawer from "./components/ReplayDrawer";

const TTL_MINUTES = formatTtlMinutes(FRESHNESS_TTL_SECONDS);

const FILTERS = [
  { key: "ALL", label: "All Corridors" },
  { key: "BLOCK_AI", label: "AI Blocked (Needs Human)" },
  { key: "GATE_REVIEW", label: "Needs Review" },
  { key: "AUTO_FIRE", label: "Auto-Alert Ready" },
  { key: "STALE", label: `Old Data (>${TTL_MINUTES} min)` },
];

function outcomeBadgeClass(outcome) {
  if (outcome === "BLOCK_AI") return "red";
  if (outcome === "GATE_REVIEW") return "amber";
  return "green";
}

function severityBadgeClass(severity) {
  if (severity === "RED") return "red";
  if (severity === "AMBER") return "amber";
  return "green";
}

export default function App() {
  const [decisions, setDecisions] = useState(INITIAL_DECISIONS);
  const [activeFilter, setActiveFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState(null);

  const safeDecisions = useMemo(
    () => (Array.isArray(decisions) ? decisions.filter((d) => d && typeof d === "object") : []),
    [decisions]
  );

  const selectedRecord = useMemo(
    () =>
      selectedId
        ? safeDecisions.find((d) => (d?.decision_id || d?.idempotency_key) === selectedId) || null
        : null,
    [safeDecisions, selectedId]
  );

  const stats = useMemo(() => {
    const total = safeDecisions.length;
    const redWarnings = safeDecisions.filter((d) =>
      Boolean(d?.inputs?.corridor_state?.active_red_warning)
    ).length;
    const needsReview = safeDecisions.filter(
      (d) => getEffectiveOutcome(d) === "GATE_REVIEW"
    ).length;
    const stale = safeDecisions.filter(
      (d) => formatAgeBadge(getValidReportAge(d?.inputs?.corridor_state)).isStale
    ).length;
    const blocked = safeDecisions.filter((d) => d?.gate_outcome === "BLOCK_AI").length;
    return { total, redWarnings, needsReview, stale, blocked };
  }, [safeDecisions]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return safeDecisions.filter((record) => {
      const state = record?.inputs?.corridor_state || null;
      const corridorId = typeof state?.corridor_id === "string" ? state.corridor_id : "";
      const meta =
        (corridorId && Object.prototype.hasOwnProperty.call(CORRIDOR_META, corridorId)
          ? CORRIDOR_META[corridorId]
          : null) || { name: corridorId, region: "" };
      const effectiveOutcome = getEffectiveOutcome(record);
      const isStale = formatAgeBadge(getValidReportAge(state)).isStale;

      if (activeFilter === "STALE" && !isStale) return false;
      if (["BLOCK_AI", "GATE_REVIEW", "AUTO_FIRE"].includes(activeFilter)) {
        if (effectiveOutcome !== activeFilter) return false;
      }

      if (!q) return true;
      return (
        corridorId.toLowerCase().includes(q) ||
        String(meta?.name ?? "").toLowerCase().includes(q) ||
        String(meta?.region ?? "").toLowerCase().includes(q) ||
        String(record?.decision_id ?? "").toLowerCase().includes(q)
      );
    });
  }, [safeDecisions, activeFilter, search]);

  function handleRecordUpdated(updated) {
    const updatedKey = updated?.decision_id || updated?.idempotency_key;
    if (!updated || typeof updated !== "object" || !updatedKey) return;
    setDecisions((prev) =>
      (Array.isArray(prev) ? prev : []).map((d) =>
        (d?.decision_id || d?.idempotency_key) === updatedKey ? updated : d
      )
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark">FG</div>
            <div>
              <h1>FogGuard AI</h1>
              <p>Auditable Winter Corridor &amp; Decision Replay Console</p>
            </div>
          </div>
          <div className="topbar-meta">
            <span className="meta-pill amber" title={`Policy v${POLICY_VERSION}`}>
              Safety Policy Active
            </span>
            <span className="meta-pill">{TTL_MINUTES}-min limit</span>
            <span className="meta-pill">{IS_LIVE_API ? "Live API" : "Sample Data"}</span>
          </div>
        </div>
      </header>

      <main className="container">
        {/* Top KPI Strip */}
        <section className="kpi-grid" aria-label="Summary metrics">
          <div className="kpi-card">
            <div className="kpi-label">Monitored Corridors</div>
            <div className="kpi-value">{stats.total}</div>
            <div className="kpi-sub">Active corridors tracked</div>
          </div>
          <div className="kpi-card red">
            <div className="kpi-label">Active RED Warnings</div>
            <div className="kpi-value">{stats.redWarnings}</div>
            <div className="kpi-sub">AI cannot clear or downgrade</div>
          </div>
          <div className="kpi-card amber">
            <div className="kpi-label">Needs Review</div>
            <div className="kpi-value">{stats.needsReview}</div>
            <div className="kpi-sub">Waiting for human check</div>
          </div>
          <div className="kpi-card amber">
            <div className="kpi-label">Old Data (&gt;{TTL_MINUTES} min)</div>
            <div className="kpi-value">{stats.stale}</div>
            <div className="kpi-sub">Past {TTL_MINUTES}-min limit</div>
          </div>
          <div className="kpi-card red">
            <div className="kpi-label">AI Blocked</div>
            <div className="kpi-value">{stats.blocked}</div>
            <div className="kpi-sub">Restricted actions stopped</div>
          </div>
        </section>

        {/* Filter Toolbar */}
        <section className="toolbar">
          <div className="filter-group" role="tablist" aria-label="Filter corridors">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                className={`filter-btn ${activeFilter === f.key ? "active" : ""}`}
                onClick={() => setActiveFilter(f.key)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <input
            id="corridor-search"
            name="corridor-search"
            type="search"
            className="search-input"
            aria-label="Search corridors"
            placeholder="Search corridor or highway..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </section>

        {/* Corridor Card Grid */}
        {filtered.length === 0 ? (
          <div className="empty-state">
            No corridors match your current filter. Try clearing the search or selecting{" "}
            <strong>All Corridors</strong>.
          </div>
        ) : (
          <section className="corridor-grid" aria-label="Corridor cards">
            {filtered.map((record, idx) => {
              const state = record?.inputs?.corridor_state || null;
              const rawCorridorId = typeof state?.corridor_id === "string" ? state.corridor_id : "";
              const corridorId = rawCorridorId.trim() ? rawCorridorId : "Unknown corridor";
              const meta =
                (rawCorridorId && Object.prototype.hasOwnProperty.call(CORRIDOR_META, rawCorridorId)
                  ? CORRIDOR_META[rawCorridorId]
                  : null) || {
                  name: corridorId,
                  region: "Corridor",
                  visibility_meters: null,
                };
              const recordId = record?.decision_id || record?.idempotency_key || null;
              const ageInfo = formatAgeBadge(getValidReportAge(state));
              const effectiveOutcome = getEffectiveOutcome(record);
              const humanApproved = isHumanApprovedOverride(record, effectiveOutcome);
              const latestOverride = getLatestOverride(record);
              const triggerReasons = Array.isArray(record?.trigger_reasons)
                ? record.trigger_reasons
                : [];
              const primaryReason = triggerReasons[0] || null;
              const overrideHistory = Array.isArray(record?.override_history)
                ? record.override_history.filter((entry) => entry && typeof entry === "object")
                : [];
              const overrideCount = overrideHistory.length;
              const reasonClass =
                effectiveOutcome === "BLOCK_AI"
                  ? "block"
                  : effectiveOutcome === "GATE_REVIEW"
                  ? "review"
                  : "";
              const cardReasonText = humanApproved
                ? `Approved by ${latestOverride?.actor_id || "dispatcher"}: ${
                    latestOverride?.reason || "No reason recorded."
                  }`
                : primaryReason
                ? formatTriggerReason(primaryReason)
                : effectiveOutcome === "BLOCK_AI"
                ? "Action blocked by safety policy — human escalation required."
                : effectiveOutcome === "GATE_REVIEW"
                ? "Held for human review before alerting."
                : "Enough recent reports match — ready for automatic alert.";

              return (
                <article
                  key={recordId || `${corridorId}-${idx}`}
                  className={`corridor-card ${recordId && selectedId === recordId ? "selected" : ""}`}
                  onClick={() => recordId && setSelectedId(recordId)}
                >
                  <div className="card-top">
                    <div>
                      <div className="corridor-id mono">{corridorId}</div>
                      <h2 className="corridor-title">{meta?.name || corridorId}</h2>
                      <div className="corridor-region">{meta?.region || "Corridor"}</div>
                    </div>
                    <span className={`badge ${severityBadgeClass(state?.active_severity)}`}>
                      {typeof state?.active_severity === "string" && state.active_severity
                        ? state.active_severity
                        : "—"}
                    </span>
                  </div>

                  <div className="badge-row">
                    <span className={`badge ${outcomeBadgeClass(effectiveOutcome)}`}>
                      {formatEffectiveOutcomeLabel(record, effectiveOutcome)}
                    </span>
                    <span className={`badge ${ageInfo.isStale ? "stale stale-dot" : "fresh"}`}>
                      {ageInfo.label}
                    </span>
                    {Boolean(state?.source_conflict_detected) && (
                      <span className="badge ice">Reports Disagree</span>
                    )}
                  </div>

                  <div className="metrics-grid metrics-grid-plain">
                    <div className="metric-item metric-full">
                      <span>{formatVisibility(meta?.visibility_meters)}</span>
                    </div>
                    <div className="metric-item">
                      <span>{formatReportsChecked(state?.agreeing_sources)}</span>
                    </div>
                    <div className="metric-item">
                      <span>Manual Changes: {overrideCount}</span>
                    </div>
                  </div>

                  <div className={`card-reason ${reasonClass}`}>{cardReasonText}</div>

                  <div className="card-footer" style={{ justifyContent: "flex-end" }}>
                    <span className="replay-link">View History →</span>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </main>

      <ReplayDrawer
        record={selectedRecord}
        onClose={() => setSelectedId(null)}
        onRecordUpdated={handleRecordUpdated}
      />
    </div>
  );
}
