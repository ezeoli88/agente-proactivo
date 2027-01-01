import { memo, useEffect, useRef, useState } from "react";
import {
  EFFORTS,
  effortLabel,
  findModelOption,
  getProviderCatalog,
  normalizeEffortForModel,
  PROVIDER_LIST,
  type EffortLevel,
  type ModelCatalogMap,
  type ProviderId,
} from "@agente-proactivo/shared";

interface PickerStripProps {
  provider: ProviderId;
  model: string;
  effort: EffortLevel;
  catalogs?: Partial<ModelCatalogMap>;
  placement?: "up" | "down";
  onRefreshModels?: () => Promise<void> | void;
  onChange: (next: {
    provider: ProviderId;
    model: string;
    effort: EffortLevel;
  }) => void;
}

const SOURCE_LABELS: Record<"live" | "cache" | "fallback", string> = {
  live: "en vivo",
  cache: "caché",
  fallback: "base",
};

export const PickerStrip = memo(function PickerStrip({
  provider,
  model,
  effort,
  catalogs,
  placement = "up",
  onRefreshModels,
  onChange,
}: PickerStripProps) {
  const [openMenu, setOpenMenu] = useState<"provider" | "model" | "effort" | null>(
    null,
  );
  const [refreshing, setRefreshing] = useState(false);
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

  const catalog = getProviderCatalog(provider, catalogs);
  const models = catalog.models;
  const activeModel = findModelOption(provider, model, catalogs);
  const modelDisplay = activeModel?.label ?? model;
  const supportedEfforts = activeModel ? activeModel.supportedEfforts : [];
  const showEffort = supportedEfforts.length > 0;
  const effectiveEffort = normalizeEffortForModel(effort, activeModel);
  const visibleEfforts = EFFORTS.filter((ef) => supportedEfforts.includes(ef.id));

  const handleRefresh = async () => {
    if (!onRefreshModels || refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshModels();
    } finally {
      setRefreshing(false);
    }
  };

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
          <div className={`popover-surface picker-pop${placement === "down" ? " picker-pop-down" : ""}`}>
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
                    const nextCat = getProviderCatalog(p.id, catalogs);
                    const nextModel = nextCat.models.some((m) => m.id === model)
                      ? model
                      : nextCat.defaultModel;
                    const nextModelOpt = findModelOption(p.id, nextModel, catalogs);
                    const nextEffort = normalizeEffortForModel(effort, nextModelOpt);
                    onChange({
                      provider: p.id,
                      model: nextModel,
                      effort: nextEffort,
                    });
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
          title={activeModel?.hint ? `${modelDisplay} (${activeModel.hint})` : model}
          style={{
            height: 24,
            padding: "0 6px",
            fontSize: 12,
            color: "var(--ink-2)",
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            maxWidth: 165,
          }}
          onClick={() =>
            setOpenMenu((prev) => (prev === "model" ? null : "model"))
          }
        >
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {modelDisplay}
          </span>
          <Chevron />
        </button>

        {openMenu === "model" && (
          <div className={`popover-surface picker-pop${placement === "down" ? " picker-pop-down" : ""}`} style={{ minWidth: 236 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "4px 8px 6px",
                borderBottom: "1px solid var(--hairline)",
                marginBottom: 4,
                fontSize: 11,
                color: "var(--ink-3)",
              }}
            >
              <span className="mono">
                {provider} · {SOURCE_LABELS[catalog.source]}
              </span>
              {onRefreshModels && (
                <button
                  type="button"
                  className="btn-ghost mono"
                  disabled={refreshing}
                  style={{
                    fontSize: 11,
                    padding: "2px 6px",
                    color: "var(--ink-2)",
                  }}
                  onClick={() => void handleRefresh()}
                >
                  {refreshing ? "…" : "Actualizar"}
                </button>
              )}
            </div>

            {models.map((m) => {
              const active = m.id === (activeModel?.id ?? model);
              return (
                <button
                  key={m.id}
                  type="button"
                  className="btn-ghost picker-item"
                  style={{
                    color: active ? "var(--ink-1)" : "var(--ink-2)",
                    background: active ? "var(--bg-active)" : "transparent",
                  }}
                  onClick={() => {
                    const nextEffort = normalizeEffortForModel(effort, m);
                    onChange({ provider, model: m.id, effort: nextEffort });
                    setOpenMenu(null);
                  }}
                >
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {m.label}
                  </span>
                  <span
                    className="mono"
                    style={{
                      color: "var(--ink-3)",
                      fontSize: 11,
                      flexShrink: 0,
                    }}
                  >
                    {m.hint ? m.hint : active ? "•" : ""}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Effort (only shown when selected model supports adjustable reasoning effort) */}
      {showEffort && (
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
            <span>{effortLabel(effectiveEffort)}</span>
            <Chevron />
          </button>

          {openMenu === "effort" && (
            <div className={`popover-surface picker-pop${placement === "down" ? " picker-pop-down" : ""}`}>
              {visibleEfforts.map((ef) => {
                const active = ef.id === effectiveEffort;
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
      )}
    </div>
  );
});

function Chevron() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      style={{ opacity: 0.55, flexShrink: 0 }}
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}
