import { useMemo } from "react";

export function FogIcon({ severity = "AMBER", size = 26 }) {
  const accent =
    severity === "RED"
      ? "#fca5a5"
      : severity === "AMBER"
      ? "#fbbf24"
      : "#67e8f9";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="wx-icon"
    >
      <path
        d="M9.5 18.5h13a4.5 4.5 0 0 0 .8-8.92A6.5 6.5 0 0 0 10.6 8.6a4.5 4.5 0 0 0-1.1 9.9Z"
        fill="rgba(255,255,255,0.16)"
        stroke="rgba(255,255,255,0.82)"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path
        d="M7 22.5h14"
        stroke={accent}
        strokeWidth="1.7"
        strokeLinecap="round"
        className="wx-fog-line-1"
      />
      <path
        d="M11 26.2h13.5"
        stroke="rgba(255,255,255,0.65)"
        strokeWidth="1.5"
        strokeLinecap="round"
        className="wx-fog-line-2"
      />
      {severity === "RED" && (
        <circle cx="24" cy="10" r="3" fill="#ef4444" className="wx-alert-dot" />
      )}
    </svg>
  );
}

export function RiskCurveChart({ severity = "RED", statusLabel = "Dangerous", riskScore = 78 }) {
  const clamped = Math.max(15, Math.min(96, riskScore));
  // Smooth rising curve endpoint coordinates (within 220x104 viewBox)
  const endX = 166;
  const endY = Math.round(78 - (clamped / 100) * 46);
  const strokeColor =
    severity === "RED" ? "#f97316" : severity === "AMBER" ? "#fbbf24" : "#38bdf8";

  return (
    <div className="risk-curve-wrap">
      <svg
        viewBox="0 0 220 104"
        className="risk-curve-svg"
        role="img"
        aria-label={`Risk status curve: ${statusLabel}`}
      >
        <defs>
          <linearGradient id="fgCurveGrad" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.9" />
            <stop offset="52%" stopColor="#e2f1ff" stopOpacity="0.95" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="1" />
          </linearGradient>
          <linearGradient id="fgCurveArea" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.22" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
          </linearGradient>
          <filter id="fgSoftGlow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="3.2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Subtle reference baseline */}
        <line
          x1="12"
          y1={endY}
          x2="208"
          y2={endY}
          stroke="rgba(255,255,255,0.14)"
          strokeWidth="1"
          strokeDasharray="3 4"
        />

        {/* Soft area under curve */}
        <path
          d={`M 14 82 C 74 82, 126 78, ${endX} ${endY} L ${endX} 92 L 14 92 Z`}
          fill="url(#fgCurveArea)"
          className="curve-area-fade"
        />

        {/* Animated glowing risk curve */}
        <path
          key={`${severity}-${clamped}`}
          d={`M 14 82 C 74 82, 126 78, ${endX} ${endY} Q 178 ${endY - 12}, 194 ${Math.max(12, endY - 22)}`}
          fill="none"
          stroke="url(#fgCurveGrad)"
          strokeWidth="2.8"
          strokeLinecap="round"
          filter="url(#fgSoftGlow)"
          className="curve-stroke-draw"
        />

        {/* Horizontal hairline notch at node */}
        <line
          x1={endX - 18}
          y1={endY}
          x2={endX + 26}
          y2={endY}
          stroke="rgba(255,255,255,0.4)"
          strokeWidth="1"
        />

        {/* Pulsing beacon dot */}
        <circle
          cx={endX}
          cy={endY}
          r="9"
          fill={strokeColor}
          fillOpacity="0.28"
          className="beacon-ring"
        />
        <circle
          cx={endX}
          cy={endY}
          r="4.5"
          fill="#0b1016"
          stroke="#ffffff"
          strokeWidth="2"
        />
      </svg>

      <div
        className={`risk-callout ${severity.toLowerCase()}`}
        style={{ top: `${Math.max(14, Math.min(52, (endY / 104) * 100 - 16))}%` }}
      >
        <span>{statusLabel}</span>
      </div>
    </div>
  );
}

const PIN_POSITIONS = {
  "DEL-JAI-NH48": { x: 40, y: 63 },
  "DEL-AGR-YE": { x: 54, y: 61 },
  "DEL-CHD-NH44": { x: 48, y: 36 },
  "DEL-LKO-AE": { x: 71, y: 65 },
  "DEL-AMR-NH44": { x: 34, y: 31 },
  "DEL-DEH-NH334": { x: 61, y: 34 },
};

export function CorridorGlobe({ items = [], activeId, onSelect }) {
  return (
    <div className="globe-stage">
      {/* Decorative faded side orbs matching reference aesthetic */}
      <div className="globe-echo left" aria-hidden="true" />
      <div className="globe-echo right" aria-hidden="true" />

      <div className="globe-sphere" role="region" aria-label="Corridor selector map">
        <svg viewBox="0 0 120 120" className="globe-svg" aria-hidden="true">
          <defs>
            <radialGradient id="fgGlobeLight" cx="44%" cy="58%" r="60%">
              <stop offset="0%" stopColor="#d97706" stopOpacity="0.62" />
              <stop offset="48%" stopColor="#7c3e18" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#090d12" stopOpacity="0.95" />
            </radialGradient>
            <clipPath id="fgGlobeClip">
              <circle cx="60" cy="60" r="56" />
            </clipPath>
          </defs>

          <circle cx="60" cy="60" r="56" fill="url(#fgGlobeLight)" />

          <g clipPath="url(#fgGlobeClip)">
            {/* Subtle orbital latitude/longitude grid */}
            <ellipse
              cx="60"
              cy="60"
              rx="56"
              ry="20"
              fill="none"
              stroke="rgba(255,255,255,0.08)"
              strokeWidth="0.7"
            />
            <ellipse
              cx="60"
              cy="60"
              rx="28"
              ry="56"
              fill="none"
              stroke="rgba(255,255,255,0.08)"
              strokeWidth="0.7"
            />
            <line
              x1="4"
              y1="60"
              x2="116"
              y2="60"
              stroke="rgba(255,255,255,0.07)"
              strokeWidth="0.7"
            />

            {/* Stylized North India corridor landmass silhouette */}
            <path
              d="M28 18 L52 14 L74 28 L96 42 L90 70 L78 96 L56 108 L40 94 L24 72 L18 46 Z"
              fill="rgba(245, 166, 91, 0.24)"
              stroke="rgba(255, 224, 190, 0.16)"
              strokeWidth="0.8"
            />

            {/* Faint highway links from Delhi hub */}
            <g stroke="rgba(255,255,255,0.22)" strokeWidth="0.8" strokeDasharray="2 3">
              <line x1="49" y1="53" x2="40" y2="63" />
              <line x1="49" y1="53" x2="54" y2="61" />
              <line x1="49" y1="53" x2="48" y2="36" />
              <line x1="49" y1="53" x2="71" y2="65" />
              <line x1="49" y1="53" x2="34" y2="31" />
              <line x1="49" y1="53" x2="61" y2="34" />
            </g>
          </g>

          <circle
            cx="60"
            cy="60"
            r="56"
            fill="none"
            stroke="rgba(255,255,255,0.14)"
            strokeWidth="1"
          />
        </svg>

        {/* Interactive corridor marker pins */}
        {items.map((item) => {
          const pos = PIN_POSITIONS[item.corridorId] || { x: 50, y: 50 };
          const isActive = item.recordId === activeId;
          const isRed = item.severity === "RED";
          return (
            <button
              key={item.recordId}
              type="button"
              className={`globe-pin ${isActive ? "active" : ""} ${isRed ? "red" : ""}`}
              style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
              onClick={() => onSelect(item.recordId)}
              title={`${item.name} (${item.visibilityLabel})`}
              aria-label={`Spotlight ${item.name}`}
            >
              <span className="pin-pulse" />
              <span className="pin-core" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

function buildSmoothWavePath(points) {
  if (points.length === 0) return "";
  if (points.length === 1) return `M 0 ${points[0].y} L 1000 ${points[0].y}`;
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const midX = (p0.x + p1.x) / 2;
    d += ` C ${midX} ${p0.y}, ${midX} ${p1.y}, ${p1.x} ${p1.y}`;
  }
  return d;
}

export function CorridorWave({ items = [], activeId, onSelect }) {
  const { points, pathD, activePoint } = useMemo(() => {
    const count = items.length;
    if (count === 0) return { points: [], pathD: "", activePoint: null };
    const step = 1000 / count;
    const pts = items.map((item, idx) => {
      const vis =
        typeof item.visibility === "number" && Number.isFinite(item.visibility)
          ? item.visibility
          : 120;
      // Lower visibility => slightly higher dramatic peak on the risk wave
      const normalizedRisk = 1 - Math.max(0, Math.min(1, vis / 280));
      const y = Math.round(78 - normalizedRisk * 48);
      return {
        ...item,
        x: Math.round(step * idx + step / 2),
        y,
      };
    });
    const activePt = pts.find((p) => p.recordId === activeId) || pts[0];
    return {
      points: pts,
      pathD: buildSmoothWavePath(pts),
      activePoint: activePt,
    };
  }, [items, activeId]);

  if (items.length === 0) return null;

  return (
    <section className="wave-timeline" aria-label="Corridor visibility wave">
      <div className="wave-labels-top">
        {points.map((pt) => {
          const isActive = pt.recordId === activePoint?.recordId;
          return (
            <button
              key={pt.recordId}
              type="button"
              className={`wave-top-btn ${isActive ? "active" : ""}`}
              onClick={() => onSelect(pt.recordId)}
            >
              {pt.shortName}
            </button>
          );
        })}
      </div>

      <div className="wave-svg-wrap">
        <svg viewBox="0 0 1000 104" preserveAspectRatio="none" className="wave-svg">
          <defs>
            <linearGradient id="fgWaveStroke" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="rgba(255,255,255,0.28)" />
              <stop offset="45%" stopColor="rgba(255,255,255,0.92)" />
              <stop offset="100%" stopColor="rgba(255,255,255,0.34)" />
            </linearGradient>
            <linearGradient id="fgWaveFill" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="rgba(251,146,60,0.16)" />
              <stop offset="100%" stopColor="rgba(251,146,60,0)" />
            </linearGradient>
            <filter id="fgWaveGlow" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <path
            d={`${pathD} L ${points[points.length - 1].x} 104 L ${points[0].x} 104 Z`}
            fill="url(#fgWaveFill)"
          />
          <path
            d={pathD}
            fill="none"
            stroke="url(#fgWaveStroke)"
            strokeWidth="2.2"
            strokeLinecap="round"
            className="wave-stroke-draw"
          />

          {activePoint && (
            <g className="wave-active-marker">
              <line
                x1={activePoint.x}
                y1={activePoint.y + 8}
                x2={activePoint.x}
                y2="104"
                stroke="rgba(255,255,255,0.42)"
                strokeWidth="1.2"
                strokeDasharray="3 4"
              />
              <circle
                cx={activePoint.x}
                cy={activePoint.y}
                r="14"
                fill="rgba(255,255,255,0.28)"
                filter="url(#fgWaveGlow)"
                className="beacon-ring"
              />
              <circle cx={activePoint.x} cy={activePoint.y} r="5.5" fill="#ffffff" />
            </g>
          )}
        </svg>
      </div>

      <div className="wave-values-bottom">
        {points.map((pt) => {
          const isActive = pt.recordId === activePoint?.recordId;
          return (
            <button
              key={pt.recordId}
              type="button"
              className={`wave-bottom-btn ${isActive ? "active" : ""}`}
              onClick={() => onSelect(pt.recordId)}
            >
              <span>{pt.visibilityShort}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
