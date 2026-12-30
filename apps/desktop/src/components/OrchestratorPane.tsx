import { useEffect, useRef, useState, type FormEvent } from "react";
import type {
  AgentThread,
  BotConfig,
  BotMood,
  EffortLevel,
  ModelCatalogMap,
  OrchestratorMessage,
  ProviderId,
  RuntimeState,
} from "@agente-proactivo/shared";
import { isAndroidApp, openAndroidPairingScreen } from "../lib/androidBridge";
import { MiniSphereThinking } from "./MiniSphereThinking";
import { PickerStrip } from "./PickerStrip";
import { QrCodeSvg } from "./QrCodeSvg";
import {
  BrandedDecisionCard,
  inferDecisionBrand,
  RichCardList,
} from "./RichCards";
import { RichText } from "./RichText";
import { SphereBot } from "./SphereBot";
import { StatusIcon } from "./StatusIcon";
import { StreamingText } from "./StreamingText";

interface OrchestratorPaneProps {
  config: BotConfig;
  mood: BotMood;
  resolvedDark: boolean;
  connected: boolean;
  models: ModelCatalogMap;
  runtime: RuntimeState;
  streamingText: string;
  messages: OrchestratorMessage[];
  threads: AgentThread[];
  onRename: (name: string) => void;
  onToggleTheme: () => void;
  onKillSwitch: () => void;
  onResumeRuntime: () => void;
  onCancelQueuedMessage: (queueId: string) => void;
  onOpenSettings: () => void;
  onToggleRightPanel: () => void;
  onRefreshModels: () => Promise<void>;
  onChangeDefaults: (next: {
    provider: ProviderId;
    model: string;
    effort: EffortLevel;
  }) => void;
  onSendMessage: (text: string) => void;
  onOpenThread: (threadId: string) => void;
  onTriggerDecision: (messageId: string) => void;
  onRejectDecision: (messageId: string) => void;
}

export function OrchestratorPane({
  config,
  mood,
  resolvedDark,
  connected,
  models,
  runtime,
  streamingText,
  messages,
  threads,
  onRename,
  onToggleTheme,
  onKillSwitch,
  onResumeRuntime,
  onCancelQueuedMessage,
  onOpenSettings,
  onToggleRightPanel,
  onRefreshModels,
  onChangeDefaults,
  onSendMessage,
  onOpenThread,
  onTriggerDecision,
  onRejectDecision,
}: OrchestratorPaneProps) {
  const [input, setInput] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(config.name);
  const [copiedCardId, setCopiedCardId] = useState<string | null>(null);
  const [botMenuOpen, setBotMenuOpen] = useState(false);

  const botMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const streamContentRef = useRef<HTMLDivElement | null>(null);
  const wasStreamingRef = useRef(false);
  const streamedMessageIdsRef = useRef<Set<string>>(new Set());

  if (streamingText.length > 0) {
    wasStreamingRef.current = true;
  } else if (wasStreamingRef.current) {
    const last = messages[messages.length - 1];
    if (last?.role === "bot") {
      streamedMessageIdsRef.current.add(last.id);
    }
    wasStreamingRef.current = false;
  }

  useEffect(() => {
    setDraftName(config.name);
  }, [config.name]);

  useEffect(() => {
    if (!botMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        botMenuWrapRef.current &&
        !botMenuWrapRef.current.contains(e.target as Node)
      ) {
        setBotMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setBotMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [botMenuOpen]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, streamingText, runtime.orchestratorBusy, runtime.activityLabel]);

  // Keep scrolling smoothly as animated StreamingText reveals new lines
  useEffect(() => {
    const contentEl = streamContentRef.current;
    if (!contentEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      const distFromBottom =
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      if (distFromBottom < 140) {
        scroller.scrollTop = scroller.scrollHeight;
      }
    });
    ro.observe(contentEl);
    return () => ro.disconnect();
  }, []);

  const anyActive =
    runtime.orchestratorBusy || runtime.activeThreadIds.length > 0;
  const queuedMessages = runtime.queuedOrchestratorMessages ?? [];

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
        {/* Top-Center Floating Sphere + Frosted Editable Name Pill + Pop-out Action Buttons */}
        <div
          ref={botMenuWrapRef}
          className={`float-center-bot${botMenuOpen ? " is-menu-open" : ""}`}
          style={{ gridColumn: 2 }}
        >
          <SphereBot
            mood={mood}
            finish={config.finish}
            name={config.name}
            menuOpen={botMenuOpen}
            onActivate={() => {
              setEditingName(false);
              setBotMenuOpen((v) => !v);
            }}
          />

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
                onClick={() => {
                  setBotMenuOpen(false);
                  setEditingName(true);
                }}
              >
                {config.name}
              </button>
            )}
          </div>

          <div
            role="menu"
            aria-label={`Acciones de ${config.name}`}
            aria-hidden={!botMenuOpen}
            className={`bot-radial-menu${botMenuOpen ? " is-open" : ""}`}
          >
            <div className="bot-radial-slot slot-left">
              {config.paused ? (
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={botMenuOpen ? 0 : -1}
                  className="float-circle-btn is-paused"
                  aria-label="Reanudar monitoreo, objetivos y schedules"
                  title="Reanudar monitoreo, objetivos y schedules"
                  onClick={() => {
                    onResumeRuntime();
                    setBotMenuOpen(false);
                  }}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <polygon points="7 5 19 12 7 19 7 5" />
                  </svg>
                </button>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={botMenuOpen ? 0 : -1}
                  className={`float-circle-btn${anyActive ? " is-danger" : ""}`}
                  aria-label={
                    anyActive
                      ? "Kill switch: detener corridas activas y pausar todo"
                      : "Pausar monitoreo, objetivos y schedules"
                  }
                  title={
                    anyActive
                      ? "Kill switch: detener corridas activas y pausar todo"
                      : "Pausar monitoreo, objetivos y schedules"
                  }
                  onClick={() => {
                    onKillSwitch();
                    setBotMenuOpen(false);
                  }}
                >
                  {anyActive ? (
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                    >
                      <rect x="6" y="6" width="12" height="12" rx="2" />
                    </svg>
                  ) : (
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                    >
                      <line x1="9" y1="6" x2="9" y2="18" />
                      <line x1="15" y1="6" x2="15" y2="18" />
                    </svg>
                  )}
                </button>
              )}
            </div>

            <div className="bot-radial-slot slot-center">
              <button
                type="button"
                role="menuitem"
                tabIndex={botMenuOpen ? 0 : -1}
                className="float-circle-btn"
                aria-label={
                  resolvedDark ? "Cambiar a modo claro" : "Cambiar a modo oscuro"
                }
                title={
                  resolvedDark ? "Cambiar a modo claro" : "Cambiar a modo oscuro"
                }
                onClick={() => {
                  onToggleTheme();
                  setBotMenuOpen(false);
                }}
              >
                {resolvedDark ? (
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <circle cx="12" cy="12" r="4" />
                    <line x1="12" y1="2" x2="12" y2="4" />
                    <line x1="12" y1="20" x2="12" y2="22" />
                    <line x1="4.93" y1="4.93" x2="6.34" y2="6.34" />
                    <line x1="17.66" y1="17.66" x2="19.07" y2="19.07" />
                    <line x1="2" y1="12" x2="4" y2="12" />
                    <line x1="20" y1="12" x2="22" y2="12" />
                    <line x1="4.93" y1="19.07" x2="6.34" y2="17.66" />
                    <line x1="17.66" y1="6.34" x2="19.07" y2="4.93" />
                  </svg>
                ) : (
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                  </svg>
                )}
              </button>
            </div>

            <div className="bot-radial-slot slot-right">
              <button
                type="button"
                role="menuitem"
                tabIndex={botMenuOpen ? 0 : -1}
                className="float-circle-btn"
                aria-label="Ajustes (tema, acabado de esfera, nombre y Tailscale)"
                title="Ajustes (tema, acabado de esfera, nombre y Tailscale)"
                onClick={() => {
                  setBotMenuOpen(false);
                  onOpenSettings();
                }}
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
            </div>
          </div>
        </div>

        {/* Top-Right Sidebar Toggle */}
        <div
          style={{
            gridColumn: 3,
            justifySelf: "end",
            display: "flex",
            alignItems: "center",
            gap: 6,
            pointerEvents: "auto",
          }}
        >
          <button
            type="button"
            className="float-circle-btn"
            aria-label="Mostrar u ocultar panel de hilos"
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
        <div ref={streamContentRef} className="orch-stream">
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
            const skipEnterAnim = streamedMessageIdsRef.current.has(m.id);
            const decisionBrand = m.decisionCard
              ? inferDecisionBrand(m.decisionCard)
              : undefined;
            const visibleCards = (m.cards ?? []).filter((c) => {
              if (decisionBrand === "gmail" && c.type === "gmail") return false;
              if (decisionBrand === "calendar" && c.type === "calendar") {
                return false;
              }
              return true;
            });

            const visibleActions = (m.actions ?? []).filter(
              (act) =>
                !(
                  m.decisionCard &&
                  act.label.startsWith("Pendiente de confirmación:")
                ),
            );

            return (
              <div
                key={m.id}
                className={skipEnterAnim ? undefined : "msg-enter"}
                style={{ display: "flex", flexDirection: "column", gap: 10 }}
              >
                {m.text && (
                  <div className="prose-text">
                    <RichText text={m.text} />
                  </div>
                )}

                {visibleCards.length > 0 && (
                  <RichCardList cards={visibleCards} resolvedDark={resolvedDark} />
                )}

                {visibleActions.length > 0 && (
                  <div className="action-chips">
                    {visibleActions.map((act, idx) => (
                      <span
                        key={`${m.id}-act-${idx}`}
                        className={`action-chip${act.ok ? "" : " is-err"}`}
                        title={act.detail || act.action}
                      >
                        <span className="action-chip-mark">
                          {act.ok ? "✓" : "✕"}
                        </span>
                        <span>{act.label}</span>
                      </span>
                    ))}
                  </div>
                )}

                {m.mobileCard && (
                  <div className="soft-surface mobile-inline-card">
                    <div className="mobile-inline-head">
                      <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-1)" }}>
                        App Android · Tailscale
                      </span>
                      <span
                        className="mono"
                        style={{
                          fontSize: 11,
                          color: m.mobileCard.apkAvailable
                            ? "var(--sig-ok)"
                            : "var(--sig-warn)",
                        }}
                      >
                        {m.mobileCard.apkAvailable
                          ? `APK listo${m.mobileCard.apkSizeBytes ? ` · ${(m.mobileCard.apkSizeBytes / (1024 * 1024)).toFixed(1)} MB` : ""}`
                          : m.mobileCard.building
                            ? "Compilando APK..."
                            : "APK sin compilar"}
                      </span>
                    </div>

                    {m.mobileCard.mobileInstallUrl ? (
                      <div className="mobile-inline-body">
                        {!isAndroidApp() && (
                          <QrCodeSvg
                            value={m.mobileCard.mobileInstallUrl}
                            size={144}
                            alt="QR para instalar app Android"
                          />
                        )}
                        <div className="mobile-inline-meta">
                          <div style={{ fontSize: 12.5, color: "var(--ink-2)", lineHeight: 1.45 }}>
                            Escanea con tu Android, descarga e instala el APK y toca{" "}
                            <strong>Abrir</strong>: entra conectado directo.
                          </div>
                          {m.mobileCard.tailscaleUrl && (
                            <div
                              className="mono"
                              style={{ fontSize: 11, color: "var(--ink-3)", wordBreak: "break-all" }}
                            >
                              {m.mobileCard.tailscaleUrl}
                            </div>
                          )}
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 2 }}>
                            <a
                              href={m.mobileCard.mobileInstallUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn-primary"
                              style={{ padding: "5px 11px", fontSize: 12, textDecoration: "none" }}
                            >
                              Abrir descarga
                            </a>
                            <button
                              type="button"
                              className="btn-outline"
                              style={{ padding: "5px 10px", fontSize: 12 }}
                              onClick={() => {
                                void navigator.clipboard
                                  .writeText(m.mobileCard!.mobileInstallUrl!)
                                  .then(() => {
                                    setCopiedCardId(m.id);
                                    setTimeout(() => setCopiedCardId(null), 1800);
                                  });
                              }}
                            >
                              {copiedCardId === m.id ? "Copiado ✓" : "Copiar enlace"}
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="mono" style={{ fontSize: 11.5, color: "var(--ink-2)" }}>
                        Activa Tailscale en esta PC (IP 100.x) para generar el QR de descarga.
                      </div>
                    )}
                  </div>
                )}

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
                  <div className="prose-text">
                    <RichText text={m.followUpText} />
                  </div>
                )}

                {m.decisionCard && (
                  <BrandedDecisionCard
                    card={m.decisionCard}
                    messageId={m.id}
                    hasLinkedThread={Boolean(linkedThread)}
                    onOpenThread={
                      linkedThread
                        ? () => onOpenThread(linkedThread.id)
                        : undefined
                    }
                    onTrigger={() => onTriggerDecision(m.id)}
                    onReject={() => onRejectDecision(m.id)}
                  />
                )}
              </div>
            );
          })}

          {(runtime.orchestratorBusy || runtime.activityLabel || streamingText) && (
            <div
              className="msg-enter"
              style={{ display: "flex", flexDirection: "column", gap: 8 }}
            >
              {streamingText && (
                <div className="prose-text">
                  <StreamingText text={streamingText} />
                </div>
              )}
              {(runtime.orchestratorBusy || runtime.activityLabel) &&
                !streamingText && (
                  <MiniSphereThinking
                    finish={config.finish}
                    name={config.name}
                    label={runtime.activityLabel}
                  />
                )}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Floating Pill Composer + Queued Tray + Provider/Model/Effort */}
      <div className="composer-dock">
        <div className="composer-inner">
          {queuedMessages.length > 0 && (
            <div className="queue-tray msg-enter">
              <div className="queue-tray-head mono">
                <span>En cola ({queuedMessages.length})</span>
              </div>
              {queuedMessages.map((q) => (
                <div key={q.id} className="queue-tray-item">
                  <span className="queue-tray-text">{q.text}</span>
                  <button
                    type="button"
                    className="btn-ghost"
                    title="Quitar de la cola"
                    style={{
                      padding: "2px 6px",
                      fontSize: 11,
                      color: "var(--ink-3)",
                      flexShrink: 0,
                    }}
                    onClick={() => onCancelQueuedMessage(q.id)}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          <form onSubmit={handleSubmit} className="composer-box composer-pill">
            <input
              type="text"
              className="composer-input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                runtime.orchestratorBusy
                  ? `Encolar siguiente mensaje para ${config.name}...`
                  : `Envía un mensaje a ${config.name}...`
              }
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
              justifyContent:
                !connected ||
                config.paused ||
                (queuedMessages.length === 0 && runtime.orchestratorQueueLength > 0)
                  ? "space-between"
                  : "flex-end",
              padding: "0 8px",
              gap: 8,
            }}
          >
            {(!connected ||
              config.paused ||
              (queuedMessages.length === 0 && runtime.orchestratorQueueLength > 0)) && (
              <span
                className="mono"
                style={{
                  fontSize: 12,
                  color: !connected || config.paused ? "var(--sig-warn)" : "var(--ink-3)",
                }}
              >
                {!connected ? (
                  <>
                    reconectando daemon...
                    {isAndroidApp() && (
                      <>
                        {" · "}
                        <button
                          type="button"
                          onClick={() => openAndroidPairingScreen()}
                          style={{
                            background: "none",
                            border: 0,
                            padding: 0,
                            color: "inherit",
                            textDecoration: "underline",
                            cursor: "pointer",
                            font: "inherit",
                          }}
                        >
                          re-vincular
                        </button>
                      </>
                    )}
                  </>
                ) : config.paused
                  ? "pausado (kill switch)"
                  : `tareas en cola: ${runtime.orchestratorQueueLength}`}
              </span>
            )}

            <PickerStrip
              provider={config.provider}
              model={config.model}
              effort={config.effort}
              catalogs={models}
              onRefreshModels={onRefreshModels}
              onChange={onChangeDefaults}
            />
          </div>
        </div>
      </div>
    </main>
  );
}
