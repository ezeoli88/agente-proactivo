import { useEffect, useRef, useState } from "react";
import {
  EFFORTS,
  effortLabel,
  PROVIDER_LIST,
  PROVIDERS,
  type EffortLevel,
  type ProviderId,
} from "@agente-proactivo/shared";

interface PickerStripProps {
  provider: ProviderId;
  model: string;
  effort: EffortLevel;
  onChange: (next: {
    provider: ProviderId;
    model: string;
    effort: EffortLevel;
  }) => void;
}

export function PickerStrip({
  provider,
  model,
  effort,
  onChange,
}: PickerStripProps) {
  const [openMenu, setOpenMenu] = useState<"provider" | "model" | "effort" | null>(
    null,
  );
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const models = (PROVIDERS[provider] ?? PROVIDERS.claude).models;

  return (
    <div
      ref={rootRef}
      style={{ display: "flex", alignItems: "center", gap: 4 }}
    >
      {/* Provider */}
      <div className="picker-wrap">
        <button
          type="button"
          className="btn-ghost mono"
          style={{
            height: 24,
            padding: "0 6px",
            fontSize: 12,
            color: "var(--ink-2)",
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
          }}
          onClick={() =>
            setOpenMenu((prev) => (prev === "provider" ? null : "provider"))
          }
        >
          <span>{provider}</span>
          <Chevron />
        </button>

        {openMenu === "provider" && (
          <div className="popover-surface picker-pop">
            {PROVIDER_LIST.map((p) => {
              const active = p.id === provider;
              return (
                <button
                  key={p.id}
                  type="button"
                  className="btn-ghost picker-item"
                  style={{
                    color: active ? "var(--ink-1)" : "var(--ink-2)",
                    background: active ? "var(--bg-active)" : "transparent",
                  }}
                  onClick={() => {
                    const nextModel = p.models.includes(model)
                      ? model
                      : p.defaultModel;
                    onChange({ provider: p.id, model: nextModel, effort });
                    setOpenMenu(null);
                  }}
                >
                  <span>{p.label}</span>
                  <span className="mono" style={{ color: "var(--ink-3)" }}>
                    {p.id}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <span style={{ color: "var(--ink-3)", fontSize: 12, userSelect: "none" }}>
        /
      </span>

      {/* Model */}
      <div className="picker-wrap">
        <button
          type="button"
          className="btn-ghost mono"
          style={{
            height: 24,
            padding: "0 6px",
            fontSize: 12,
            color: "var(--ink-2)",
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
          }}
          onClick={() =>
            setOpenMenu((prev) => (prev === "model" ? null : "model"))
          }
        >
          <span>{model}</span>
          <Chevron />
        </button>

        {openMenu === "model" && (
          <div className="popover-surface picker-pop">
            {models.map((m) => {
              const active = m === model;
              return (
                <button
                  key={m}
                  type="button"
                  className="btn-ghost picker-item mono"
                  style={{
                    color: active ? "var(--ink-1)" : "var(--ink-2)",
                    background: active ? "var(--bg-active)" : "transparent",
                  }}
                  onClick={() => {
                    onChange({ provider, model: m, effort });
                    setOpenMenu(null);
                  }}
                >
                  <span>{m}</span>
                  {active && <span>•</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Effort */}
      <div className="picker-wrap">
        <button
          type="button"
          className="btn-ghost mono"
          style={{
            height: 24,
            padding: "0 6px",
            fontSize: 12,
            color: "var(--ink-3)",
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
          }}
          onClick={() =>
            setOpenMenu((prev) => (prev === "effort" ? null : "effort"))
          }
        >
          <span>{effortLabel(effort)}</span>
          <Chevron />
        </button>

        {openMenu === "effort" && (
          <div className="popover-surface picker-pop">
            {EFFORTS.map((ef) => {
              const active = ef.id === effort;
              return (
                <button
                  key={ef.id}
                  type="button"
                  className="btn-ghost picker-item"
                  style={{
                    color: active ? "var(--ink-1)" : "var(--ink-2)",
                    background: active ? "var(--bg-active)" : "transparent",
                  }}
                  onClick={() => {
                    onChange({ provider, model, effort: ef.id });
                    setOpenMenu(null);
                  }}
                >
                  <span>{ef.label}</span>
                  <span style={{ color: "var(--ink-3)" }}>{ef.hint}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function Chevron() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      style={{ opacity: 0.55 }}
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}
