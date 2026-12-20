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
import {
  CorridorGlobe,
  CorridorWave,
  FogIcon,
  RiskCurveChart,
} from "./components/AtmosphereWidgets";

const TTL_MINUTES = formatTtlMinutes(FRESHNESS_TTL_SECONDS);

const FILTERS = [
  { key: "ALL", label: "All" },
  { key: "BLOCK_AI", label: "AI Blocked" },
  { key: "GATE_REVIEW", label: "Needs Review" },
  { key: "AUTO_FIRE", label: "Auto-Ready" },
  { key: "STALE", label: `Stale (>${TTL_MINUTES}m)` },
];

const SHORT_NAMES = {
  "DEL-JAI-NH48": "Jaipur",
  "DEL-CHD-NH44": "Chandigarh",
  "DEL-AGR-YE": "Agra",
  "DEL-LKO-AE": "Lucknow",
  "DEL-AMR-NH44": "Amritsar",
  "DEL-DEH-NH334": "Dehradun",
};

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

function getConditionHeadline(visibilityMeters, effectiveOutcome, state) {
  const topLine =
    typeof visibilityMeters !== "number"
      ? "Fog monitoring"
      : visibilityMeters < 80
      ? "Dense fog"
      : visibilityMeters < 160
      ? "Moderate fog"
      : visibilityMeters < 220
      ? "Light fog"
      : "Partly misty";

  if (effectiveOutcome === "BLOCK_AI") {
    return [topLine, "AI blocked for safety"];
  }
  if (state?.source_conflict_detected) {
    return [topLine, "with conflicting sensors"];
  }
  if (effectiveOutcome === "GATE_REVIEW") {
    return [topLine, "awaiting human review"];
  }
  return [topLine, "corridor checks aligned"];
}

function getShortCondition(visibilityMeters) {
  if (typeof visibilityMeters !== "number") return "Unknown";
  if (visibilityMeters < 80) return "Dense Fog";
  if (visibilityMeters < 160) return "Moderate Fog";
  if (visibilityMeters < 220) return "Light Fog";
  return "Clear / Mist";
}

function formatShortTimestamp(iso) {
  if (typeof iso !== "string" || !iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString("en-US", {
      weekday: "long",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  } catch {
    return iso;
  }
}

function computeRiskScore(record, ageInfo) {
  const severity = record?.inputs?.corridor_state?.active_severity;
  const effective = getEffectiveOutcome(record);
  let score = severity === "RED" ? 72 : severity === "AMBER" ? 48 : 24;
  if (effective === "BLOCK_AI") score += 18;
  else if (effective === "GATE_REVIEW") score += 10;
  if (ageInfo?.isStale) score += 6;
  return Math.max(15, Math.min(96, score));
}

export default function App() {
  const [decisions, setDecisions] = useState(INITIAL_DECISIONS);
  const [activeFilter, setActiveFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [spotlightId, setSpotlightId] = useState(
    INITIAL_DECISIONS[0]?.decision_id || null
  );
  const [selectedId, setSelectedId] = useState(null);

  const safeDecisions = useMemo(
    () =>
      Array.isArray(decisions)
        ? decisions.filter((d) => d && typeof d === "object")
        : [],
    [decisions]
  );

  const selectedRecord = useMemo(
    () =>
      selectedId
        ? safeDecisions.find(
            (d) => (d?.decision_id || d?.idempotency_key) === selectedId
          ) || null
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
    const blocked = safeDecisions.filter(
      (d) => d?.gate_outcome === "BLOCK_AI"
    ).length;
    const riskPercent = total > 0 ? Math.round(((redWarnings + blocked) / (total * 2)) * 100) : 0;
    return { total, redWarnings, needsReview, stale, blocked, riskPercent };
  }, [safeDecisions]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return safeDecisions.filter((record) => {
      const state = record?.inputs?.corridor_state || null;
      const corridorId =
        typeof state?.corridor_id === "string" ? state.corridor_id : "";
      const meta =
        (corridorId &&
        Object.prototype.hasOwnProperty.call(CORRIDOR_META, corridorId)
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

  const spotlightRecord = useMemo(() => {
    const found = safeDecisions.find(
      (d) => (d?.decision_id || d?.idempotency_key) === spotlightId
    );
    return found || filtered[0] || safeDecisions[0] || null;
  }, [safeDecisions, filtered, spotlightId]);

  const spotlightKey =
    spotlightRecord?.decision_id || spotlightRecord?.idempotency_key || null;
  const spotState = spotlightRecord?.inputs?.corridor_state || null;
  const spotCorridorId =
    typeof spotState?.corridor_id === "string" ? spotState.corridor_id : "";
  const spotMeta =
    (spotCorridorId &&
    Object.prototype.hasOwnProperty.call(CORRIDOR_META, spotCorridorId)
      ? CORRIDOR_META[spotCorridorId]
      : null) || {
      name: spotCorridorId || "Unknown Corridor",
      region: "Corridor",
      visibility_meters: null,
    };
  const spotOutcome = spotlightRecord
    ? getEffectiveOutcome(spotlightRecord)
    : "GATE_REVIEW";
  const spotHumanApproved = spotlightRecord
    ? isHumanApprovedOverride(spotlightRecord, spotOutcome)
    : false;
  const spotAge = formatAgeBadge(getValidReportAge(spotState));
  const spotSeverity =
    typeof spotState?.active_severity === "string" && spotState.active_severity
      ? spotState.active_severity
      : "AMBER";
  const [headlineLine1, headlineLine2] = getConditionHeadline(
    spotMeta?.visibility_meters,
    spotOutcome,
    spotState
  );
  const spotRiskScore = spotlightRecord
    ? computeRiskScore(spotlightRecord, spotAge)
    : 50;
  const spotStatusLabel = spotHumanApproved
    ? "Approved"
    : spotOutcome === "BLOCK_AI"
    ? "Dangerous"
    : spotOutcome === "GATE_REVIEW"
    ? "Needs Review"
    : "Clear";

  // Normalized items for Globe + Wave Timeline
  const corridorItems = useMemo(
    () =>
      safeDecisions.map((record) => {
        const state = record?.inputs?.corridor_state || null;
        const cid =
          typeof state?.corridor_id === "string" ? state.corridor_id : "";
        const meta =
          (cid && Object.prototype.hasOwnProperty.call(CORRIDOR_META, cid)
            ? CORRIDOR_META[cid]
            : null) || { name: cid || "Corridor", region: "", visibility_meters: null };
        const vis = meta?.visibility_meters;
        return {
          recordId: record?.decision_id || record?.idempotency_key,
          corridorId: cid,
          name: meta.name,
          shortName: SHORT_NAMES[cid] || cid.split("-")[1] || cid,
          visibility: vis,
          visibilityShort: typeof vis === "number" ? `${vis}m` : "—",
          visibilityLabel: formatVisibility(vis),
          severity: state?.active_severity || "AMBER",
          outcome: getEffectiveOutcome(record),
          ageInfo: formatAgeBadge(getValidReportAge(state)),
          record,
        };
      }),
    [safeDecisions]
  );

  // Featured two mini-cards matching the reference right-side panel
  const featuredCards = useMemo(() => {
    const others = filtered.filter(
      (d) => (d?.decision_id || d?.idempotency_key) !== spotlightKey
    );
    return (others.length > 0 ? others : filtered).slice(0, 2);
  }, [filtered, spotlightKey]);

  function handleRecordUpdated(updated) {
    const updatedKey = updated?.decision_id || updated?.idempotency_key;
    if (!updated || typeof updated !== "object" || !updatedKey) return;
    setDecisions((prev) =>
      (Array.isArray(prev) ? prev : []).map((d) =>
        (d?.decision_id || d?.idempotency_key) === updatedKey ? updated : d
      )
    );
  }

  function handleSelectCorridor(recordId, openDrawer = false) {
    if (!recordId) return;
    setSpotlightId(recordId);
    if (openDrawer) setSelectedId(recordId);
  }

  return (
    <div className="app-shell">
      {/* Live atmospheric drifting fog layers */}
      <div className="atmosphere-bg" aria-hidden="true">
        <div className="bg-photo" />
        <div className="fog-layer fog-layer-1" />
        <div className="fog-layer fog-layer-2" />
        <div className="horizon-glow" />
        <div className="bg-vignette" />
      </div>

      {/* Main Glass Window Frame */}
      <div className="atmosphere-frame">
        {/* HERO STAGE: Left Glass Rail + Open Atmospheric Canvas */}
        <section className="hero-stage">
          {/* LEFT FROSTED-GLASS RAIL */}
          <aside className="side-rail">
            <div className="rail-brand">
              <span className="rail-wordmark">FogGuard</span>
              <svg
                viewBox="0 0 120 12"
                className="rail-brand-arc"
                aria-hidden="true"
              >
                <path
                  d="M8 9 Q60 -2 112 9"
                  fill="none"
                  stroke="rgba(255,255,255,0.42)"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                />
              </svg>
            </div>

            <div className="rail-section">
              <div className="rail-section-label">Status</div>
              <div className="status-glass-card">
                <div className="status-card-top">
                  <span className="trend-pill">
                    <span className="trend-arrow">↑</span> {stats.riskPercent}%
                  </span>
                  <span
                    className="status-shield-dot"
                    title={`Policy v${POLICY_VERSION} enforced`}
                  >
                    ?
                  </span>
                </div>

                <RiskCurveChart
                  severity={spotSeverity}
                  statusLabel={spotStatusLabel}
                  riskScore={spotRiskScore}
                />
              </div>

              <button
                type="button"
                className="rail-more-btn"
                onClick={() => spotlightKey && setSelectedId(spotlightKey)}
              >
                <span>See Replay Details</span>
                <span className="chevron">›</span>
              </button>
            </div>

            <div className="rail-section rail-globe-section">
              <div className="rail-globe-head">
                <span className="rail-section-label">Select Corridor</span>
                <div className="globe-dots" aria-hidden="true">
                  <span className="nav-arrow">➤</span>
                  <span className="dot active" />
                  <span className="dot" />
                </div>
              </div>

              <CorridorGlobe
                items={corridorItems}
                activeId={spotlightKey}
                onSelect={(id) => handleSelectCorridor(id, false)}
              />

              <button
                type="button"
                className="rail-location-pill"
                onClick={() => spotlightKey && setSelectedId(spotlightKey)}
              >
                {spotMeta.name}
              </button>
            </div>
          </aside>

          {/* RIGHT OPEN ATMOSPHERIC STAGE */}
          <div className="main-stage">
            {/* Top Bar */}
            <header className="stage-topbar">
              <div className="location-meta">
                <span className="pin-icon" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7Zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z" />
                  </svg>
                </span>
                <span className="loc-name">{spotMeta.name}</span>
                <span className="loc-date">
                  ( {formatShortTimestamp(spotlightRecord?.timestamp) || "Live Monitoring"} )
                </span>
              </div>

              <div className="topbar-actions">
                <div className={`search-pill-wrap ${searchOpen || search ? "open" : ""}`}>
                  <button
                    type="button"
                    className="icon-circle-btn"
                    aria-label="Toggle corridor search"
                    onClick={() => setSearchOpen((v) => !v)}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <circle cx="11" cy="11" r="7" />
                      <line x1="20" y1="20" x2="16.2" y2="16.2" strokeLinecap="round" />
                    </svg>
                  </button>
                  {(searchOpen || search) && (
                    <input
                      id="corridor-search"
                      name="corridor-search"
                      type="search"
                      className="hero-search-input"
                      aria-label="Search corridors"
                      placeholder="Search corridor..."
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      autoFocus
                    />
                  )}
                </div>

                <button
                  type="button"
                  className="cta-glass-pill"
                  onClick={() => spotlightKey && setSelectedId(spotlightKey)}
                  title={`Policy v${POLICY_VERSION}`}
                >
                  {IS_LIVE_API ? "Live API" : "Policy Active"}
                </button>
              </div>
            </header>

            {/* Hero Metric & Narrative Row */}
            <div className="hero-metric-row">
              <div className="hero-temp-block">
                <div className="hero-big-metric" key={spotlightKey}>
                  <span className="metric-numeral">
                    {typeof spotMeta?.visibility_meters === "number"
                      ? `${spotMeta.visibility_meters}m`
                      : "—"}
                  </span>
                  <span className="metric-fog-veil" aria-hidden="true" />
                </div>

                <div className="hero-stacked-pills">
                  <span className={`hl-pill ${severityBadgeClass(spotSeverity)}`}>
                    <em>SEV</em> <strong>{spotSeverity}</strong>
                  </span>
                  <span className={`hl-pill ${spotAge.isStale ? "amber" : ""}`}>
                    <em>AGE</em>{" "}
                    <strong>
                      {getValidReportAge(spotState) !== null
                        ? `${Math.max(1, Math.round(getValidReportAge(spotState) / 60))}m`
                        : "N/A"}
                    </strong>
                  </span>
                </div>
              </div>

              <div className="hero-narrative">
                <p>
                  With auditable policy gates and a {TTL_MINUTES}-min freshness limit,
                  every corridor decision keeps an immutable replay record for human review.
                </p>
              </div>
            </div>

            {/* Editorial Headline + Quick Glass Corridor Cards */}
            <div className="hero-middle-row">
              <div className="editorial-headline" key={`${spotlightKey}-hl`}>
                <h1 className="headline-l1">{headlineLine1}</h1>
                <h2 className="headline-l2">{headlineLine2}</h2>
                <div className="headline-badges">
                  <span className={`badge ${outcomeBadgeClass(spotOutcome)}`}>
                    {formatEffectiveOutcomeLabel(spotlightRecord, spotOutcome)}
                  </span>
                  <span className={`badge ${spotAge.isStale ? "stale stale-dot" : "fresh"}`}>
                    {spotAge.label}
                  </span>
                  {Boolean(spotState?.source_conflict_detected) && (
                    <span className="badge ice">Reports Disagree</span>
                  )}
                </div>
              </div>

              <div className="recent-panel">
                <div className="recent-head">
                  <span>Nearby Corridors</span>
                  <a href="#corridor-console" className="see-all-link">
                    See All <span>›</span>
                  </a>
                </div>
                <div className="mini-card-grid">
                  {featuredCards.map((rec) => {
                    const st = rec?.inputs?.corridor_state || null;
                    const cid = typeof st?.corridor_id === "string" ? st.corridor_id : "";
                    const meta =
                      (cid && Object.prototype.hasOwnProperty.call(CORRIDOR_META, cid)
                        ? CORRIDOR_META[cid]
                        : null) || { name: cid, visibility_meters: null };
                    const id = rec?.decision_id || rec?.idempotency_key;
                    const sev = st?.active_severity || "AMBER";
                    return (
                      <button
                        key={id}
                        type="button"
                        className="mini-glass-card"
                        onClick={() => handleSelectCorridor(id, false)}
                        onDoubleClick={() => handleSelectCorridor(id, true)}
                      >
                        <div className="mini-card-top">
                          <FogIcon severity={sev} size={28} />
                          <span className="mini-metric">
                            {typeof meta.visibility_meters === "number"
                              ? `${meta.visibility_meters}m`
                              : "—"}
                          </span>
                        </div>
                        <div className="mini-card-title">
                          {SHORT_NAMES[cid] || meta.name}
                        </div>
                        <div className="mini-card-sub">
                          {getShortCondition(meta.visibility_meters)}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Bottom Sinusoidal Corridor Wave Strip */}
            <CorridorWave
              items={corridorItems}
              activeId={spotlightKey}
              onSelect={(id) => handleSelectCorridor(id, false)}
            />
          </div>
        </section>

        {/* FULL AUDIT CONSOLE BELOW STAGE */}
        <section id="corridor-console" className="console-section">
          {/* KPI Strip */}
          <div className="kpi-grid" aria-label="Summary metrics">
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
          </div>

          {/* Filter Toolbar */}
          <div className="toolbar">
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
            <div className="toolbar-meta-pills">
              <span className="meta-pill amber" title={`Policy v${POLICY_VERSION}`}>
                Policy v{POLICY_VERSION}
              </span>
              <span className="meta-pill">{TTL_MINUTES}-min TTL</span>
            </div>
          </div>

          {/* Corridor Card Grid */}
          {filtered.length === 0 ? (
            <div className="empty-state">
              No corridors match your current filter. Try clearing the search or selecting{" "}
              <strong>All</strong>.
            </div>
          ) : (
            <div className="corridor-grid" aria-label="Corridor cards">
              {filtered.map((record, idx) => {
                const state = record?.inputs?.corridor_state || null;
                const rawCorridorId =
                  typeof state?.corridor_id === "string" ? state.corridor_id : "";
                const corridorId = rawCorridorId.trim()
                  ? rawCorridorId
                  : "Unknown corridor";
                const meta =
                  (rawCorridorId &&
                  Object.prototype.hasOwnProperty.call(CORRIDOR_META, rawCorridorId)
                    ? CORRIDOR_META[rawCorridorId]
                    : null) || {
                    name: corridorId,
                    region: "Corridor",
                    visibility_meters: null,
                  };
                const recordId =
                  record?.decision_id || record?.idempotency_key || null;
                const ageInfo = formatAgeBadge(getValidReportAge(state));
                const effectiveOutcome = getEffectiveOutcome(record);
                const humanApproved = isHumanApprovedOverride(
                  record,
                  effectiveOutcome
                );
                const latestOverride = getLatestOverride(record);
                const triggerReasons = Array.isArray(record?.trigger_reasons)
                  ? record.trigger_reasons
                  : [];
                const primaryReason = triggerReasons[0] || null;
                const overrideHistory = Array.isArray(record?.override_history)
                  ? record.override_history.filter(
                      (entry) => entry && typeof entry === "object"
                    )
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
                    style={{ animationDelay: `${idx * 55}ms` }}
                    className={`corridor-card ${
                      recordId && selectedId === recordId ? "selected" : ""
                    } ${recordId && spotlightKey === recordId ? "spotlighted" : ""}`}
                    onClick={() => handleSelectCorridor(recordId, true)}
                  >
                    <div className="card-top">
                      <div>
                        <div className="corridor-id mono">{corridorId}</div>
                        <h2 className="corridor-title">{meta?.name || corridorId}</h2>
                        <div className="corridor-region">
                          {meta?.region || "Corridor"}
                        </div>
                      </div>
                      <span
                        className={`badge ${severityBadgeClass(state?.active_severity)}`}
                      >
                        {typeof state?.active_severity === "string" &&
                        state.active_severity
                          ? state.active_severity
                          : "—"}
                      </span>
                    </div>

                    <div className="badge-row">
                      <span className={`badge ${outcomeBadgeClass(effectiveOutcome)}`}>
                        {formatEffectiveOutcomeLabel(record, effectiveOutcome)}
                      </span>
                      <span
                        className={`badge ${ageInfo.isStale ? "stale stale-dot" : "fresh"}`}
                      >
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

                    <div className={`card-reason ${reasonClass}`}>
                      {cardReasonText}
                    </div>

                    <div className="card-footer">
                      <span className="footer-hint">Click to inspect &amp; override</span>
                      <span className="replay-link">View History →</span>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <ReplayDrawer
        record={selectedRecord}
        onClose={() => setSelectedId(null)}
        onRecordUpdated={handleRecordUpdated}
      />
    </div>
  );
}
