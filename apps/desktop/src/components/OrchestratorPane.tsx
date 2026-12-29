import { useEffect, useRef, useState, type FormEvent } from "react";
import type {
  AgentThread,
  BotConfig,
  BotMood,
  EffortLevel,
  OrchestratorMessage,
  ProviderId,
} from "@agente-proactivo/shared";
import { PickerStrip } from "./PickerStrip";
import { RichText } from "./RichText";
import { SphereBot } from "./SphereBot";
import { StatusIcon } from "./StatusIcon";

interface OrchestratorPaneProps {
  config: BotConfig;
  mood: BotMood;
  connected: boolean;
  messages: OrchestratorMessage[];
  threads: AgentThread[];
  onRename: (name: string) => void;
  onSetMood: (mood: BotMood) => void;
  onTogglePause: () => void;
  onSimulate: () => void;
  onOpenSettings: () => void;
  onToggleRightPanel: () => void;
  onChangeDefaults: (next: {
    provider: ProviderId;
    model: string;
    effort: EffortLevel;
  }) => void;
  onSendMessage: (text: string) => void;
  onOpenThread: (threadId: string) => void;
  onTriggerDecision: (messageId: string) => void;
}

const MOOD_OPTIONS: Array<{ id: BotMood; label: string }> = [
  { id: "idle", label: "Reposo" },
  { id: "thinking", label: "Pensando" },
  { id: "spawning", label: "Lanzando" },
  { id: "alert", label: "Aviso" },
  { id: "success", label: "Listo" },
  { id: "paused", label: "En pausa" },
];

export function OrchestratorPane({
  config,
  mood,
  connected,
  messages,
  threads,
  onRename,
  onSetMood,
  onTogglePause,
  onSimulate,
  onOpenSettings,
  onToggleRightPanel,
  onChangeDefaults,
  onSendMessage,
  onOpenThread,
  onTriggerDecision,
}: OrchestratorPaneProps) {
  const [input, setInput] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(config.name);
  const [menuOpen, setMenuOpen] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDraftName(config.name);
  }, [config.name]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const commitName = () => {
    const trimmed = draftName.trim();
    if (trimmed && trimmed !== config.name) {
      onRename(trimmed);
    } else {
      setDraftName(config.name);
    }
    setEditingName(false);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text) return;
    setInput("");
    onSendMessage(text);
  };

  return (
    <main className="center-pane">
      {/* Floating top overlay: sphere + frosted editable name pill glide over scrolling chat */}
      <div className="top-float-mist">
        {/* Top-Left Circular Menu */}
        <div ref={menuRef} style={{ position: "relative", pointerEvents: "auto" }}>
          <button
            type="button"
            className="float-circle-btn"
            title="Estados del bot y acciones rápidas"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
            >
              <line x1="5" y1="9" x2="19" y2="9" />
              <line x1="5" y1="15" x2="14" y2="15" />
            </svg>
          </button>

          {menuOpen && (
            <div
              className="popover-surface"
              style={{
                position: "absolute",
                left: 0,
                top: 44,
                width: 224,
                padding: 8,
                zIndex: 40,
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div
                style={{
                  padding: "4px 8px 0",
                  fontSize: 12,
                  fontWeight: 500,
                  color: "var(--ink-3)",
                }}
              >
                Estado de la esfera
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 4,
                }}
              >
                {MOOD_OPTIONS.map((opt) => {
                  const active = mood === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className="btn-ghost"
                      style={{
                        textAlign: "left",
                        fontSize: 12,
                        padding: "6px 10px",
                        color: active ? "var(--ink-1)" : "var(--ink-2)",
                        background: active ? "var(--bg-active)" : "transparent",
                        fontWeight: active ? 500 : 400,
                      }}
                      onClick={() => {
                        onSetMood(opt.id);
                        setMenuOpen(false);
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div
                style={{
                  borderTop: "1px solid var(--hairline)",
                  paddingTop: 6,
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                }}
              >
                <button
                  type="button"
                  className="btn-ghost"
                  style={{
                    textAlign: "left",
                    fontSize: 12,
                    padding: "6px 10px",
                    color: "var(--ink-1)",
                  }}
                  onClick={() => {
                    onSimulate();
                    setMenuOpen(false);
                  }}
                >
                  Simular evento PR
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  style={{
                    textAlign: "left",
                    fontSize: 12,
                    padding: "6px 10px",
                  }}
                  onClick={() => {
                    onTogglePause();
                    setMenuOpen(false);
                  }}
                >
                  {config.paused ? "Reanudar monitoreo" : "Pausar monitoreo"}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Top-Center Floating Sphere + Frosted Editable Name Pill */}
        <div className="float-center-bot">
          <SphereBot mood={mood} finish={config.finish} />

          <div className="name-pill-wrap">
            {editingName ? (
              <input
                autoFocus
                maxLength={18}
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onBlur={commitName}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitName();
                  if (e.key === "Escape") {
                    setDraftName(config.name);
                    setEditingName(false);
                  }
                }}
                className="name-pill name-pill-input"
              />
            ) : (
              <button
                type="button"
                className="name-pill"
                title="Clic para cambiar el nombre"
                onClick={() => setEditingName(true)}
              >
                {config.name}
              </button>
            )}
          </div>
        </div>

        {/* Top-Right Circular Controls */}
        <div style={{ display: "flex", alignItems: "center", gap: 6, pointerEvents: "auto" }}>
          <button
            type="button"
            className="float-circle-btn"
            title="Ajustes (acabado de esfera, nombre y Tailscale)"
            onClick={onOpenSettings}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>

          <button
            type="button"
            className="float-circle-btn"
            title="Mostrar u ocultar panel de hilos"
            onClick={onToggleRightPanel}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <line x1="15" y1="3" x2="15" y2="21" />
            </svg>
          </button>
        </div>
      </div>

      {/* Scrollable Editorial Chat Stream */}
      <div ref={scrollRef} className="orch-scroll">
        <div className="orch-stream">
          {messages.map((m) => {
            if (m.role === "user") {
              return (
                <div key={m.id} className="user-bubble msg-enter">
                  {m.text}
                </div>
              );
            }

            const linkedThread = m.threadId
              ? threads.find((t) => t.id === m.threadId)
              : undefined;

            return (
              <div
                key={m.id}
                className="msg-enter"
                style={{ display: "flex", flexDirection: "column", gap: 10 }}
              >
                <p className="prose-text">
                  <RichText text={m.text} />
                </p>

                {linkedThread && (
                  <div>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => onOpenThread(linkedThread.id)}
                      style={{
                        padding: "6px 8px",
                        marginLeft: -8,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 8,
                        fontSize: 12,
                        maxWidth: "100%",
                      }}
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.3"
                        style={{ opacity: 0.45, flexShrink: 0 }}
                      >
                        <path d="M3 2v5a4 4 0 0 0 4 4h6" />
                      </svg>
                      <StatusIcon status={linkedThread.status} />
                      <span
                        style={{
                          fontWeight: 500,
                          color: "var(--ink-2)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {linkedThread.title}
                      </span>
                    </button>
                  </div>
                )}

                {m.followUpText && (
                  <p className="prose-text">
                    <RichText text={m.followUpText} />
                  </p>
                )}

                {m.decisionCard && (
                  <div className="soft-surface decision-card">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: 12,
                        color: "var(--ink-3)",
                      }}
                    >
                      <span>{m.decisionCard.threadTitle}</span>
                      {linkedThread && (
                        <button
                          type="button"
                          className="btn-ghost"
                          style={{ fontSize: 12, padding: "2px 6px" }}
                          onClick={() => onOpenThread(linkedThread.id)}
                        >
                          Ver ›
                        </button>
                      )}
                    </div>

                    <p
                      style={{
                        margin: 0,
                        fontSize: 13.5,
                        lineHeight: 1.45,
                        color: "var(--ink-1)",
                      }}
                    >
                      <RichText text={m.decisionCard.question} />
                    </p>

                    <button
                      type="button"
                      className="decision-opt"
                      disabled={m.decisionCard.chosen}
                      onClick={() => onTriggerDecision(m.id)}
                    >
                      <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span
                          className="mono"
                          style={{
                            width: 20,
                            height: 20,
                            borderRadius: 6,
                            background: "var(--bg-soft)",
                            color: "var(--ink-2)",
                            fontSize: 12,
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          A
                        </span>
                        <span>{m.decisionCard.optionLabel}</span>
                      </span>
                      <span
                        style={{
                          color: m.decisionCard.chosen
                            ? "var(--sig-ok)"
                            : "var(--ink-3)",
                        }}
                      >
                        {m.decisionCard.chosen ? "✓" : "›"}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Bottom Floating Pill Composer + Provider/Model/Effort */}
      <div className="composer-dock">
        <div className="composer-inner">
          <form onSubmit={handleSubmit} className="composer-box composer-pill">
            <input
              type="text"
              className="composer-input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={`Envía un mensaje a ${config.name}...`}
            />
            <button
              type="submit"
              aria-label="Enviar al orquestador"
              className="btn-primary send-circle"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <line x1="12" y1="19" x2="12" y2="5" />
                <polyline points="5 12 12 5 19 12" />
              </svg>
            </button>
          </form>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "0 8px",
              gap: 8,
            }}
          >
            <span
              className="mono"
              style={{
                fontSize: 12,
                color: connected ? "var(--ink-3)" : "var(--sig-warn)",
              }}
            >
              {connected
                ? config.tailscaleEnabled
                  ? "bun :3742 · tailscale"
                  : "bun :3742 · local"
                : "reconectando daemon..."}
            </span>

            <PickerStrip
              provider={config.provider}
              model={config.model}
              effort={config.effort}
              onChange={onChangeDefaults}
            />
          </div>
        </div>
      </div>
    </main>
  );
}
