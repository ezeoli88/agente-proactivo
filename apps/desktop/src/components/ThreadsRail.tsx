import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { MissionEntry } from "./MissionsDialog";
import {
  effortLabel,
  findModelOption,
  type AgentGoal,
  type AgentThread,
  type EffortLevel,
  type Mission,
  type ModelCatalogMap,
  type ProviderId,
  type RuntimeState,
} from "@agente-proactivo/shared";
import { PickerStrip } from "./PickerStrip";
import { RichText } from "./RichText";
import { StatusIcon } from "./StatusIcon";
import { StreamingText } from "./StreamingText";

interface ThreadsRailProps {
  missions: Mission[];
  onMissions: (entry: MissionEntry) => void;
  threads: AgentThread[];
  threadStreams: Record<string, string>;
  goals: AgentGoal[];
  runtime: RuntimeState;
  models: ModelCatalogMap;
  openThreadId: string | null;
  onRefreshModels: () => Promise<void>;
  onOpenThread: (id: string) => void;
  onCloseThread: () => void;
  onCreateThread: () => void;
  onCancelThread: (id: string) => void;
  onCancelQueuedThreadMessage: (threadId: string, queueId: string) => void;
  onSendThreadMessage: (
    threadId: string,
    text: string,
    override: { provider: ProviderId; model: string; effort: EffortLevel },
  ) => void;
  onUpdateThreadConfig: (
    threadId: string,
    patch: Partial<{
      provider: ProviderId;
      model: string;
      effort: EffortLevel;
      status: "running" | "done" | "cancelled";
    }>,
  ) => void;
  onApproveThread: (threadId: string) => void;
  onRejectThread: (threadId: string) => void;
  onHidePanel: () => void;
}

export const ThreadsRail = memo(function ThreadsRail({
  missions,
  onMissions,
  threads,
  threadStreams,
  goals,
  runtime,
  models,
  openThreadId,
  onRefreshModels,
  onOpenThread,
  onCloseThread,
  onCreateThread,
  onCancelThread,
  onCancelQueuedThreadMessage,
  onSendThreadMessage,
  onUpdateThreadConfig,
  onApproveThread,
  onRejectThread,
  onHidePanel,
}: ThreadsRailProps) {
  const [replyInput, setReplyInput] = useState("");
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});

  const threadScrollRef = useRef<HTMLDivElement | null>(null);
  const replyInputRef = useRef<HTMLInputElement | null>(null);
  const wasThreadStreamingRef = useRef<Record<string, boolean>>({});
  const streamedThreadChatIdsRef = useRef<Set<string>>(new Set());

  const activeThread = useMemo(
    () => (openThreadId ? threads.find((t) => t.id === openThreadId) ?? null : null),
    [openThreadId, threads],
  );
  const activeThreadStream = activeThread ? threadStreams[activeThread.id] ?? "" : "";
  const mission = useMemo(
    () =>
      activeThread &&
      missions.find(
        (m) =>
          m.sourceThreadId !== activeThread.id &&
          m.runs.some((run) => run.threadId === activeThread.id),
      ),
    [activeThread, missions],
  );
  const goalsById = useMemo(() => new Map(goals.map((g) => [g.id, g])), [goals]);
  const activeThreadStepsById = useMemo(
    () => new Map((activeThread?.steps ?? []).map((s) => [s.id, s])),
    [activeThread?.steps],
  );

  if (activeThread) {
    if (activeThreadStream.length > 0) {
      wasThreadStreamingRef.current[activeThread.id] = true;
    } else if (wasThreadStreamingRef.current[activeThread.id]) {
      const last = activeThread.chat[activeThread.chat.length - 1];
      if (last?.role === "assistant") {
        streamedThreadChatIdsRef.current.add(last.id);
      }
      wasThreadStreamingRef.current[activeThread.id] = false;
    }
  }

  const activeThreadQueuedItems = activeThread
    ? runtime.queuedThreadMessages?.[activeThread.id] ?? []
    : [];
  const activeThreadQueued = activeThreadQueuedItems.length;
  const activeThreadHasRun = activeThread
    ? activeThread.steps.length > 0 ||
      activeThread.chat.some((c) => c.role === "user")
    : false;

  useEffect(() => {
    const el = threadScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeThread?.chat.length, activeThread?.steps.length, activeThreadStream]);

  const handleReplySubmit = (e: FormEvent) => {
    e.preventDefault();
    const text = replyInput.trim();
    if (!text || !activeThread) return;
    setReplyInput("");
    onSendThreadMessage(activeThread.id, text, {
      provider: activeThread.provider,
      model: activeThread.model,
      effort: activeThread.effort,
    });
  };

  const formatDuration = (ms: number) =>
    ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;

  return (
    <aside className="right-panel" aria-label="Panel de hilos">
      {/* Top Bar: Hilos only */}
      <div className="rail-topbar">
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: "var(--ink-1)",
              letterSpacing: "-0.01em",
            }}
          >
            Hilos
          </span>
          <span
            className="mono"
            style={{
              fontSize: 11.5,
              color: "var(--ink-3)",
              padding: "1px 7px",
              borderRadius: 999,
              background: "var(--bg-active)",
            }}
          >
            {threads.length}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
          <button
            type="button"
            className="btn-ghost"
            title="Nuevo hilo manual"
            aria-label="Nuevo hilo manual"
            onClick={onCreateThread}
            style={{
              width: 28,
              height: 28,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>

          <button
            type="button"
            className="btn-ghost"
            title="Ocultar panel de hilos"
            aria-label="Ocultar panel de hilos"
            onClick={onHidePanel}
            style={{
              width: 28,
              height: 28,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </div>
      </div>

      {/* THREADS LIST */}
      {!activeThread && (
        <div className="thread-list">
          {threads.length === 0 ? (
            <div
              style={{
                padding: 36,
                textAlign: "center",
                fontSize: 12.5,
                color: "var(--ink-3)",
              }}
            >
              Aún no hay hilos activos. Pídele una tarea al agente o pulsa{" "}
              <strong style={{ color: "var(--ink-2)" }}>+</strong> para abrir uno.
            </div>
          ) : (
            threads.map((t) => {
              const lastStep = t.steps[t.steps.length - 1];
              const modelOpt = findModelOption(t.provider, t.model, models);
              const modelText = modelOpt?.label ?? t.model;
              const hasEffort = !modelOpt || modelOpt.supportedEfforts.length > 0;
              const linkedGoal = t.goalId ? goalsById.get(t.goalId) : undefined;
              const threadHasRun =
                t.steps.length > 0 || t.chat.some((c) => c.role === "user");
              const rowStatus =
                t.status === "done" && !threadHasRun ? "idle" : t.status;

              return (
                <div key={t.id} className="thread-row">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 10,
                        minWidth: 0,
                      }}
                    >
                      <span style={{ marginTop: 2 }}>
                        <StatusIcon status={rowStatus} />
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 500,
                            color: "var(--ink-1)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {t.title}
                        </div>
                        <div
                          className="mono"
                          style={{
                            fontSize: 12,
                            color: "var(--ink-3)",
                            marginTop: 2,
                          }}
                        >
                          {t.provider} · {modelText}
                          {hasEffort ? ` · ${effortLabel(t.effort)}` : ""}
                        </div>
                        {linkedGoal && (
                          <div
                            style={{
                              fontSize: 11,
                              color: "var(--ink-2)",
                              marginTop: 3,
                            }}
                          >
                            Objetivo: {linkedGoal.title}
                          </div>
                        )}
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                      {t.status === "running" && (
                        <button
                          type="button"
                          className="btn-ghost"
                          style={{
                            padding: "4px 8px",
                            fontSize: 11.5,
                            color: "var(--sig-err)",
                          }}
                          onClick={() => onCancelThread(t.id)}
                        >
                          Detener
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-outline"
                        style={{ padding: "4px 10px" }}
                        onClick={() => onOpenThread(t.id)}
                      >
                        Ver
                      </button>
                    </div>
                  </div>

                  {lastStep && (
                    <div
                      className="mono"
                      style={{
                        marginTop: 8,
                        paddingLeft: 24,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        fontSize: 12,
                        color: "var(--ink-3)",
                      }}
                    >
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {lastStep.tool}: {lastStep.arg}
                      </span>
                      <span style={{ flexShrink: 0 }}>
                        {formatDuration(t.durationMs)}
                      </span>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* IN-PANEL THREAD CHAT */}
      {activeThread && (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <div className="thread-chat-subbar">
            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
              <button
                type="button"
                className="btn-ghost"
                title="Volver a la lista de hilos"
                onClick={onCloseThread}
                style={{
                  width: 28,
                  height: 28,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  color: "var(--ink-1)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {activeThread.title}
              </span>
              <StatusIcon
                status={
                  activeThread.status === "done" && !activeThreadHasRun
                    ? "idle"
                    : activeThread.status
                }
              />
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              {activeThread.status === "running" && (
                <button
                  type="button"
                  className="btn-ghost"
                  style={{
                    fontSize: 11.5,
                    padding: "3px 8px",
                    color: "var(--sig-err)",
                  }}
                  onClick={() => onCancelThread(activeThread.id)}
                >
                  Detener
                </button>
              )}
              <span
                className="mono"
                style={{
                  fontSize: 12,
                  color: "var(--ink-3)",
                  maxWidth: 110,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {activeThread.branch}
              </span>
            </div>
          </div>

          {mission ? (
            <button className="missions-link" onClick={() => onMissions({ id: mission.id })}>
              Ver misión <span>{mission.title}</span>
              <span aria-hidden>›</span>
            </button>
          ) : (
            activeThread.status === "done" &&
            activeThreadHasRun &&
            activeThread.chat.some((c) => c.role === "assistant") && (
              <button className="missions-link" onClick={() => onMissions({ source: activeThread })}>
                Revisión cruzada <span>Elegir modelos</span>
                <span aria-hidden>›</span>
              </button>
            )
          )}

          <div ref={threadScrollRef} className="thread-chat-scroll">
            {activeThread.chat.map((entry) => {
              if (entry.role === "step" && entry.stepId) {
                const step = activeThreadStepsById.get(entry.stepId);
                if (!step) return null;
                const isOpen = Boolean(expandedSteps[step.id]);
                return (
                  <div key={entry.id} className="msg-enter">
                    <button
                      type="button"
                      className="soft-surface step-card"
                      onClick={() =>
                        setExpandedSteps((prev) => ({
                          ...prev,
                          [step.id]: !prev[step.id],
                        }))
                      }
                    >
                      <span
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          minWidth: 0,
                          fontSize: 12,
                        }}
                      >
                        <StatusIcon status={step.status} />
                        <span
                          className="mono"
                          style={{
                            fontWeight: 500,
                            color: "var(--ink-2)",
                            flexShrink: 0,
                          }}
                        >
                          {step.tool}
                        </span>
                        <span
                          className="mono"
                          style={{
                            color: "var(--ink-3)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {step.arg}
                        </span>
                      </span>

                      {(step.diffAdd !== undefined ||
                        step.diffDel !== undefined) && (
                        <span className="mono" style={{ fontSize: 12, flexShrink: 0 }}>
                          <span style={{ color: "var(--sig-ok)" }}>
                            +{step.diffAdd ?? 0}
                          </span>{" "}
                          <span style={{ color: "var(--sig-err)" }}>
                            -{step.diffDel ?? 0}
                          </span>
                        </span>
                      )}
                    </button>

                    {isOpen && step.output && (
                      <div className="step-output mono">{step.output}</div>
                    )}
                  </div>
                );
              }

              if (entry.role === "user") {
                return (
                  <div
                    key={entry.id}
                    className="user-bubble msg-enter"
                    style={{ fontSize: 13.5, maxWidth: "85%", padding: "8px 14px" }}
                  >
                    {entry.text}
                  </div>
                );
              }

              const skipEnterAnim = streamedThreadChatIdsRef.current.has(entry.id);
              return (
                <div
                  key={entry.id}
                  className={skipEnterAnim ? "prose-text" : "prose-text msg-enter"}
                  style={{ fontSize: 13.5 }}
                >
                  <RichText text={entry.text} />
                </div>
              );
            })}

            {activeThreadStream && (
              <div className="prose-text msg-enter" style={{ fontSize: 13.5 }}>
                <StreamingText text={activeThreadStream} />
              </div>
            )}

            {activeThread.prNumber !== null && (
              <div style={{ display: "flex", justifyContent: "center", paddingTop: 4 }}>
                <span
                  className="mono"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--hairline)",
                    borderRadius: 999,
                    padding: "4px 12px",
                    fontSize: 12,
                    color: "var(--ink-2)",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  PR #{activeThread.prNumber}
                </span>
              </div>
            )}
          </div>

          {/* Approval or Resolved Banner */}
          <div style={{ padding: "0 16px 8px", flexShrink: 0 }}>
            {activeThread.status === "approval" && activeThread.pendingCmd && (
              <div className="banner-box" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-1)" }}>
                  Permiso requerido en este hilo
                </div>
                <div className="mono" style={{ fontSize: 12, color: "var(--ink-3)", wordBreak: "break-all" }}>
                  $ {activeThread.pendingCmd}
                </div>
                <div style={{ display: "flex", gap: 8, paddingTop: 2 }}>
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ padding: "6px 12px" }}
                    onClick={() => onApproveThread(activeThread.id)}
                  >
                    Permitir
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ fontSize: 12, padding: "6px 10px" }}
                    onClick={() => onRejectThread(activeThread.id)}
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            )}

            {!mission &&
              ((activeThread.status === "done" && activeThreadHasRun) ||
                activeThread.status === "cancelled") && (
                <div
                  className="banner-box"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 12,
                        fontWeight: 500,
                      }}
                    >
                      <StatusIcon
                        status={
                          activeThread.status === "done" && !activeThreadHasRun
                            ? "idle"
                            : activeThread.status
                        }
                      />
                      <span>
                        {activeThread.status === "cancelled"
                          ? "Este hilo fue detenido."
                          : "Este hilo está resuelto."}
                      </span>
                    </div>
                    <p style={{ margin: "2px 0 0", fontSize: 12, color: "var(--ink-3)" }}>
                      Envía un mensaje y se volverá a abrir.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn-outline"
                    style={{ padding: "5px 10px", flexShrink: 0 }}
                    onClick={() => {
                      onUpdateThreadConfig(activeThread.id, { status: "running" });
                      replyInputRef.current?.focus();
                    }}
                  >
                    Reabrir
                  </button>
                </div>
              )}
          </div>

          {/* Dedicated Right-Panel Thread Composer */}
          {!mission && (
            <div style={{ padding: "4px 16px 14px", flexShrink: 0, display: "flex", flexDirection: "column", gap: 8 }}>
              {activeThreadQueuedItems.length > 0 && (
                <div className="queue-tray msg-enter">
                  <div className="queue-tray-head mono">
                    <span>En cola ({activeThreadQueuedItems.length})</span>
                  </div>
                  {activeThreadQueuedItems.map((q) => (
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
                        onClick={() =>
                          onCancelQueuedThreadMessage(activeThread.id, q.id)
                        }
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <form onSubmit={handleReplySubmit} className="composer-box composer-rect">
                <input
                  ref={replyInputRef}
                  type="text"
                  className="composer-input"
                  value={replyInput}
                  onChange={(e) => setReplyInput(e.target.value)}
                  placeholder={
                    activeThread.status === "running"
                      ? "Encolar siguiente mensaje..."
                      : "Responder en el hilo"
                  }
                />
                <button
                  type="submit"
                  aria-label="Responder en el hilo"
                  className="btn-ghost send-circle"
                  style={{ color: "var(--ink-1)" }}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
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
                  gap: 8,
                  padding: "0 4px",
                }}
              >
                <span className="mono" style={{ fontSize: 12, color: "var(--ink-3)" }}>
                  {activeThreadQueued > 0
                    ? `en cola: ${activeThreadQueued}`
                    : activeThread.sessionId
                      ? `--resume ${activeThread.sessionId.slice(0, 10)}`
                      : "nueva sesión"}
                </span>

                <PickerStrip
                  provider={activeThread.provider}
                  model={activeThread.model}
                  effort={activeThread.effort}
                  catalogs={models}
                  onRefreshModels={onRefreshModels}
                  onChange={(next) =>
                    onUpdateThreadConfig(activeThread.id, next)
                  }
                />
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
});
