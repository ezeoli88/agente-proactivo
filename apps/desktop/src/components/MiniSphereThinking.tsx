import { memo } from "react";
import type { SphereFinish } from "@agente-proactivo/shared";

interface MiniPalette {
  top: string;
  mid: string;
  bot: string;
  eye: string;
  stroke: string;
  orbit: string;
  pearl: string;
}

const PALETTES: Record<SphereFinish, MiniPalette> = {
  obsidiana: {
    top: "#3a3a44",
    mid: "#1c1c21",
    bot: "#101013",
    eye: "#fafaf9",
    stroke: "var(--hairline-strong)",
    orbit: "var(--orbit-stroke)",
    pearl: "var(--orbit-pearl)",
  },
  porcelana: {
    top: "#ffffff",
    mid: "#f3f2ee",
    bot: "#dedcd5",
    eye: "#18181b",
    stroke: "var(--hairline-strong)",
    orbit: "var(--orbit-stroke)",
    pearl: "var(--orbit-pearl)",
  },
  grafito: {
    top: "#5a5a66",
    mid: "#3a3a42",
    bot: "#24242a",
    eye: "#ffffff",
    stroke: "var(--hairline-strong)",
    orbit: "var(--orbit-stroke)",
    pearl: "var(--orbit-pearl)",
  },
  aurora: {
    top: "#eef6ff",
    mid: "#7cb7f0",
    bot: "#2a6bb8",
    eye: "#ffffff",
    stroke: "rgba(42,107,184,0.25)",
    orbit: "rgba(42,107,184,0.42)",
    pearl: "#5da2e8",
  },
};

/**
 * Compact animated principal-agent thinking avatar shown inline in the chat
 * while the orchestrator model is reasoning (no verbose step internals).
 */
export const MiniSphereThinking = memo(function MiniSphereThinking({
  finish,
  name,
  label,
}: {
  finish: SphereFinish;
  name: string;
  label?: string | null;
}) {
  const pal = PALETTES[finish] ?? PALETTES.obsidiana;
  const gradId = `mini-sphere-grad-${finish}`;
  const statusText = label?.trim() || "Pensando…";

  return (
    <div
      className="thinking-indicator msg-enter"
      role="status"
      aria-label={`${name}: ${statusText}`}
      title={`${name}: ${statusText}`}
    >
      <div className="mini-sphere-stage">
        <svg
          width="32"
          height="32"
          viewBox="0 0 36 36"
          className="mini-sphere-svg"
          aria-hidden="true"
        >
          <defs>
            <radialGradient id={gradId} cx="35%" cy="30%" r="68%">
              <stop offset="0%" stopColor={pal.top} />
              <stop offset="58%" stopColor={pal.mid} />
              <stop offset="100%" stopColor={pal.bot} />
            </radialGradient>
          </defs>

          {/* Subtle orbiting thinking ring */}
          <g className="mini-sphere-orbit">
            <ellipse
              cx="18"
              cy="18"
              rx="15.5"
              ry="7.5"
              transform="rotate(-18 18 18)"
              fill="none"
              stroke={pal.orbit}
              strokeWidth="1.2"
            />
            <circle cx="32.7" cy="13.2" r="2.2" fill={pal.pearl} />
          </g>

          {/* Sculpted sphere body */}
          <g className="mini-sphere-body">
            <circle
              cx="18"
              cy="18"
              r="10.2"
              fill={`url(#${gradId})`}
              stroke={pal.stroke}
              strokeWidth="0.9"
            />
            <ellipse
              cx="14.5"
              cy="13.4"
              rx="2.6"
              ry="1.2"
              transform="rotate(-32 14.5 13.4)"
              fill="rgba(255,255,255,0.22)"
            />
            {/* Expressive thinking eyes */}
            <g className="mini-sphere-eyes">
              <ellipse cx="15" cy="17.8" rx="1.25" ry="1.6" fill={pal.eye} />
              <ellipse cx="21" cy="17.8" rx="1.25" ry="1.35" fill={pal.eye} />
            </g>
          </g>
        </svg>
      </div>
      <span className="thinking-label">{statusText}</span>
    </div>
  );
});
