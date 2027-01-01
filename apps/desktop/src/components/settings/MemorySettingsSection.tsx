import { lazy, Suspense, useEffect, useState } from "react";
import type {
  MemoryFile,
  MemoryFileName,
  PreferenceState,
  RuntimeState,
} from "@agente-proactivo/shared";

const PreferencesPane = lazy(() => import("../PreferencesPane"));

export interface MemorySettingsSectionProps {
  memory: MemoryFile[];
  preferences?: PreferenceState;
  runtime: RuntimeState;
  onSaveMemory: (name: MemoryFileName, content: string) => Promise<void>;
  onRunDreaming: () => Promise<string>;
}

function formatShortTime(iso: string | null) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("es-AR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso.slice(0, 16);
  }
}

export function MemorySettingsSection({
  memory,
  preferences,
  runtime,
  onSaveMemory,
  onRunDreaming,
}: MemorySettingsSectionProps) {
  const [activeMemFile, setActiveMemFile] = useState<MemoryFileName>("AGENTS.md");
  const [memDraft, setMemDraft] = useState("");
  const [memDirty, setMemDirty] = useState(false);
  const [memSavedNotice, setMemSavedNotice] = useState(false);
  const [dreamNotice, setDreamNotice] = useState<string | null>(null);

  const currentMemObj =
    memory.find((f) => f.name === activeMemFile) ?? memory[0] ?? null;

  useEffect(() => {
    if (currentMemObj && !memDirty) {
      setMemDraft(currentMemObj.content);
    }
  }, [currentMemObj?.name, currentMemObj?.updatedAt, memDirty]);

  const handleSaveMem = async () => {
    if (!currentMemObj) return;
    await onSaveMemory(currentMemObj.name, memDraft);
    setMemDirty(false);
    setMemSavedNotice(true);
    setTimeout(() => setMemSavedNotice(false), 1600);
  };

  const handleDreamNow = async () => {
    setDreamNotice(null);
    const msg = await onRunDreaming();
    setDreamNotice(msg);
    setTimeout(() => setDreamNotice(null), 4000);
  };

  return (
    <div className="st-stack">
      {/* Learned preferences & Dreaming */}
      <div className="st-block">
        <div className="st-block-head">
          <h3 className="st-block-title">Aprendizaje y consolidación</h3>
        </div>

        <div className="st-card-group">
          {preferences && (
            <div className="st-pref-wrap">
              <Suspense fallback={null}>
                <PreferencesPane state={preferences} />
              </Suspense>
            </div>
          )}

          <div className="st-setting-row">
            <div className="st-setting-info">
              <div className="st-setting-label">Dreaming · consolidación</div>
              <div className="st-setting-desc mono">
                {runtime.pendingMemorySignals} señales pendientes · últ:{" "}
                {formatShortTime(runtime.lastDreamAt)}
              </div>
              {dreamNotice && (
                <div className="st-ok-text" style={{ marginTop: 4 }}>
                  {dreamNotice}
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn-outline st-action-btn"
              disabled={runtime.dreamingActive}
              onClick={() => void handleDreamNow()}
            >
              {runtime.dreamingActive ? "Consolidando…" : "Ejecutar Dreaming"}
            </button>
          </div>
        </div>
      </div>

      {/* Markdown memory files */}
      <div className="st-block">
        <div className="st-block-head">
          <h3 className="st-block-title">Archivos de memoria</h3>
        </div>

        <div className="st-card-group st-memory-card">
          <div className="st-pill-bar">
            {memory.map((f) => {
              const active = f.name === (currentMemObj?.name ?? activeMemFile);
              return (
                <button
                  key={f.name}
                  type="button"
                  className={`st-pill-btn mono${active ? " is-active" : ""}`}
                  onClick={() => {
                    setActiveMemFile(f.name);
                    setMemDraft(f.content);
                    setMemDirty(false);
                  }}
                >
                  {f.name}
                </button>
              );
            })}
          </div>

          {currentMemObj ? (
            <>
              <div className="st-setting-desc">{currentMemObj.description}</div>

              <textarea
                className="memory-editor st-memory-editor"
                value={memDraft}
                onChange={(e) => {
                  setMemDraft(e.target.value);
                  setMemDirty(true);
                }}
              />

              <div className="st-memory-footer">
                <span className="mono st-setting-desc">
                  {memSavedNotice
                    ? "Guardado ✓"
                    : memDirty
                      ? "Cambios sin guardar"
                      : `Actualizado: ${formatShortTime(currentMemObj.updatedAt)}`}
                </span>
                <button
                  type="button"
                  className="btn-primary st-submit-btn"
                  disabled={!memDirty}
                  style={{ opacity: memDirty ? 1 : 0.45 }}
                  onClick={() => void handleSaveMem()}
                >
                  Guardar cambios
                </button>
              </div>
            </>
          ) : (
            <div className="st-empty-row">No hay archivos de memoria disponibles.</div>
          )}
        </div>
      </div>
    </div>
  );
}
