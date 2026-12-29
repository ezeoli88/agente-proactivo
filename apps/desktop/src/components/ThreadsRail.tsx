import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  effortLabel,
  type AgentThread,
  type EffortLevel,
  type ProviderId,
  type RemoteAccessInfo,
  type WatchedTarget,
} from "@agente-proactivo/shared";
import { PickerStrip } from "./PickerStrip";
import { RichText } from "./RichText";
import { StatusIcon } from "./StatusIcon";

interface ThreadsRailProps {
  threads: AgentThread[];
  watched: WatchedTarget[];
  availableClis: Record<string, boolean>;
  remote: RemoteAccessInfo;
  openThreadId: string | null;
  onOpenThread: (id: string) => void;
  onCloseThread: () => void;
  onCreateThread: () => void;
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
      status: "running" | "done";
    }>,
  ) => void;
  onApproveThread: (threadId: string) => void;
  onRejectThread: (threadId: string) => void;
  onAddWatched: (spec: string, localPath?: string) => void;
  onRemoveWatched: (id: string) => void;
  onScanNow: () => void;
  onAskRepo: (repo: string, prNumber: number | null) => void;
  onHidePanel: () => void;
}

export function ThreadsRail({
  threads,
  watched,
  availableClis,
  remote,
  openThreadId,
  onOpenThread,
  onCloseThread,
  onCreateThread,
  onSendThreadMessage,
  onUpdateThreadConfig,
  onApproveThread,
  onRejectThread,
  onAddWatched,
  onRemoveWatched,
  onScanNow,
  onAskRepo,
  onHidePanel,
}: ThreadsRailProps) {
  const [tab, setTab] = useState<"hilos" | "contexto">("hilos");
  const [replyInput, setReplyInput] = useState("");
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [repoSpec, setRepoSpec] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [scanning, setScanning] = useState(false);

  const threadScrollRef = useRef<HTMLDivElement | null>(null);
  const replyInputRef = useRef<HTMLInputElement | null>(null);

  const activeThread = openThreadId
    ? threads.find((t) => t.id === openThreadId) ?? null
    : null;

  useEffect(() => {
    if (openThreadId) setTab("hilos");
  }, [openThreadId]);

  useEffect(() => {
    const el = threadScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeThread?.chat.length, activeThread?.steps.length]);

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

  const handleAddWatch = (e: FormEvent) => {
    e.preventDefault();
    const spec = repoSpec.trim();
    if (!spec) return;
    onAddWatched(spec, localPath.trim() || undefined);
    setRepoSpec("");
    setLocalPath("");
  };

  const handleManualScan = async () => {
    setScanning(true);
    try {
      await onScanNow();
    } finally {
      setTimeout(() => setScanning(false), 450);
    }
  };

  const formatDuration = (ms: number) =>
    ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;

  const watchDotColor = (s: WatchedTarget["status"]) =>
    s === "err"
      ? "var(--sig-err)"
      : s === "warn"
        ? "var(--sig-warn)"
        : s === "ok"
          ? "var(--sig-ok)"
          : "var(--ink-3)";

  return (
    <aside className="right-panel">
      {/* Top Tabs: Hilos | Contexto | + */}
      <div className="rail-topbar">
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            className={`rail-tab ${tab === "hilos" ? "active" : ""}`}
            onClick={() => setTab("hilos")}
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
              <line x1="8" y1="6" x2="21" y2="6" />
              <line x1="8" y1="12" x2="21" y2="12" />
              <line x1="8" y1="18" x2="21" y2="18" />
              <line x1="3" y1="6" x2="3.01" y2="6" />
              <line x1="3" y1="12" x2="3.01" y2="12" />
              <line x1="3" y1="18" x2="3.01" y2="18" />
            </svg>
            <span>Hilos</span>
            <span className="mono" style={{ color: "var(--ink-3)" }}>
              {threads.length}
            </span>
          </button>

          <button
            type="button"
            className={`rail-tab ${tab === "contexto" ? "active" : ""}`}
            onClick={() => setTab("contexto")}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="18" cy="18" r="3" />
              <circle cx="6" cy="6" r="3" />
              <path d="M13 6h3a2 2 0 0 1 2 2v7" />
              <line x1="6" y1="9" x2="6" y2="21" />
            </svg>
            <span>Contexto</span>
          </button>

          <button
            type="button"
            className="btn-ghost"
            title="Nuevo hilo manual"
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
        </div>

        <button
          type="button"
          className="btn-ghost"
          title="Ocultar panel"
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

      {/* TAB 1A: THREADS LIST */}
      {tab === "hilos" && !activeThread && (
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
              Aún no hay hilos activos. Escribe al orquestador o pulsa{" "}
              <strong style={{ color: "var(--ink-2)" }}>+</strong> para lanzar uno.
            </div>
          ) : (
            threads.map((t) => {
              const lastStep = t.steps[t.steps.length - 1];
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
                        <StatusIcon status={t.status} />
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
                          {t.provider} · {t.model} · {effortLabel(t.effort)}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="btn-outline"
                      style={{ padding: "4px 10px", flexShrink: 0 }}
                      onClick={() => onOpenThread(t.id)}
                    >
                      Ver
                    </button>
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

      {/* TAB 1B: IN-PANEL THREAD CHAT */}
      {tab === "hilos" && activeThread && (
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
              <StatusIcon status={activeThread.status} />
            </div>

            <span
              className="mono"
              style={{
                fontSize: 12,
                color: "var(--ink-3)",
                maxWidth: 125,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {activeThread.branch}
            </span>
          </div>

          <div ref={threadScrollRef} className="thread-chat-scroll">
            {activeThread.chat.map((entry) => {
              if (entry.role === "step" && entry.stepId) {
                const step = activeThread.steps.find(
                  (s) => s.id === entry.stepId,
                );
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

              return (
                <p
                  key={entry.id}
                  className="prose-text msg-enter"
                  style={{ fontSize: 13.5 }}
                >
                  <RichText text={entry.text} />
                </p>
              );
            })}

            {activeThread.prNumber !== null && (
              <div style={{ display: "flex", justifyContent: "center", paddingTop: 4 }}>
                <span
                  className="mono"
                  style={{
                    background: "#ffffff",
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

            {activeThread.status === "done" && (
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
                    <StatusIcon status="done" />
                    <span>Este hilo está resuelto.</span>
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
          <div style={{ padding: "4px 16px 14px", flexShrink: 0, display: "flex", flexDirection: "column", gap: 8 }}>
            <form onSubmit={handleReplySubmit} className="composer-box composer-rect">
              <input
                ref={replyInputRef}
                type="text"
                className="composer-input"
                value={replyInput}
                onChange={(e) => setReplyInput(e.target.value)}
                placeholder="Responder en el hilo"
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
                {activeThread.sessionId
                  ? `--resume ${activeThread.sessionId.slice(0, 10)}`
                  : "nueva sesión"}
              </span>

              <PickerStrip
                provider={activeThread.provider}
                model={activeThread.model}
                effort={activeThread.effort}
                onChange={(next) =>
                  onUpdateThreadConfig(activeThread.id, next)
                }
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: CONTEXTO (REPOS, PRS, LOCAL CLIS) */}
      {tab === "contexto" && (
        <div
          style={{
            flex: 1,
            overflowY: "auto",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 18,
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                fontSize: 12,
                padding: "0 4px",
              }}
            >
              <span style={{ fontWeight: 500, color: "var(--ink-2)" }}>
                PRs y repos vigilados
              </span>
              <button
                type="button"
                className="btn-ghost mono"
                style={{ fontSize: 12, padding: "2px 8px" }}
                onClick={handleManualScan}
              >
                {scanning ? "Escaneando..." : "Escanear ahora"}
              </button>
            </div>

            {watched.length === 0 ? (
              <div
                className="soft-surface"
                style={{
                  padding: 14,
                  fontSize: 12,
                  color: "var(--ink-3)",
                }}
              >
                Todavía no hay repos vigilados. Agrega uno abajo en formato{" "}
                <code className="inline-code">owner/repo</code> o{" "}
                <code className="inline-code">owner/repo#18</code>.
              </div>
            ) : (
              watched.map((w) => (
                <div
                  key={w.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                  }}
                >
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      textAlign: "left",
                      padding: "8px 10px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                    onClick={() => onAskRepo(w.repo, w.prNumber)}
                  >
                    <span
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        minWidth: 0,
                      }}
                    >
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 999,
                          background: watchDotColor(w.status),
                          flexShrink: 0,
                        }}
                      />
                      <span
                        style={{
                          fontSize: 12.5,
                          color: "var(--ink-1)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {w.repo}
                      </span>
                      {w.prNumber !== null && (
                        <span className="mono" style={{ fontSize: 12, color: "var(--ink-3)" }}>
                          #{w.prNumber}
                        </span>
                      )}
                    </span>
                    <span style={{ fontSize: 12, color: "var(--ink-3)", flexShrink: 0 }}>
                      {w.note}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    title="Dejar de vigilar"
                    onClick={() => onRemoveWatched(w.id)}
                    style={{ padding: "4px 8px", fontSize: 12, color: "var(--ink-3)" }}
                  >
                    ✕
                  </button>
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={handleAddWatch}
            style={{
              borderTop: "1px solid var(--hairline)",
              paddingTop: 14,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <input
              type="text"
              className="mono"
              value={repoSpec}
              onChange={(e) => setRepoSpec(e.target.value)}
              placeholder="owner/repo o owner/repo#18"
              style={{
                width: "100%",
                fontSize: 12,
                padding: "8px 10px",
                borderRadius: 8,
                background: "#ffffff",
                border: "1px solid var(--hairline-strong)",
                color: "var(--ink-1)",
                outline: "none",
              }}
            />
            <div style={{ display: "flex", gap: 8 }}>
              <input
                type="text"
                className="mono"
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                placeholder="Ruta local opcional (para git worktree)"
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: 12,
                  padding: "8px 10px",
                  borderRadius: 8,
                  background: "#ffffff",
                  border: "1px solid var(--hairline)",
                  color: "var(--ink-1)",
                  outline: "none",
                }}
              />
              <button
                type="submit"
                className="btn-outline"
                style={{ padding: "8px 12px", flexShrink: 0 }}
              >
                Vigilar
              </button>
            </div>
          </form>

          <div
            style={{
              borderTop: "1px solid var(--hairline)",
              paddingTop: 14,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-2)", padding: "0 4px" }}>
              CLIs locales detectadas
            </span>
            <div
              className="soft-surface mono"
              style={{
                padding: 12,
                fontSize: 12,
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: "6px 12px",
              }}
            >
              {Object.entries(availableClis).map(([bin, ok]) => (
                <div
                  key={bin}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <span style={{ color: "var(--ink-2)" }}>{bin}</span>
                  <span style={{ color: ok ? "var(--sig-ok)" : "var(--ink-3)" }}>
                    {ok ? "listo" : "no hallado"}
                  </span>
                </div>
              ))}
            </div>

            <div
              className="soft-surface mono"
              style={{
                padding: 12,
                fontSize: 12,
                color: "var(--ink-3)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Daemon</span>
                <span style={{ color: "var(--ink-2)" }}>{remote.localUrl}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Tailscale</span>
                <span style={{ color: "var(--ink-2)" }}>
                  {remote.enabled
                    ? remote.tailscaleUrl ?? "esperando IP 100.x"
                    : "solo local"}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
