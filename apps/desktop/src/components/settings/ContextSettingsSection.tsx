import { useState, type FormEvent } from "react";
import {
  isProviderId,
  type ConnectorConfig,
  type ConnectorId,
  type ConnectorState,
  type ConnectorTransport,
  type DiscoveredMcpServer,
  type McpServerState,
  type McpTransport,
  type ModelCatalogMap,
  type PersonalContextSnapshot,
  type RemoteAccessInfo,
  type RunTrace,
  type RuntimeState,
  type WatchedTarget,
} from "@agente-proactivo/shared";

export interface ContextSettingsSectionProps {
  connectors: ConnectorState[];
  personalContext: PersonalContextSnapshot;
  mcpServers: McpServerState[];
  watched: WatchedTarget[];
  availableClis: Record<string, boolean>;
  models: ModelCatalogMap;
  traces: RunTrace[];
  runtime: RuntimeState;
  remote: RemoteAccessInfo;
  onUpdateConnector: (
    id: ConnectorId,
    patch: Partial<{
      enabled: boolean;
      transport: ConnectorTransport;
      syncIntervalMs: number;
      config: Partial<ConnectorConfig>;
    }>,
  ) => Promise<void>;
  onSyncConnector: (id: ConnectorId) => Promise<void>;
  onSyncAllConnectors: () => Promise<void>;
  onRunBriefingNow: () => Promise<void>;
  onCreateMcpServer: (input: {
    name: string;
    transport: McpTransport;
    url?: string | null;
    command?: string | null;
    args?: string[];
  }) => Promise<void>;
  onUpdateMcpServer: (
    id: string,
    patch: Partial<{ enabled: boolean; autoApproveReadOnly: boolean }>,
  ) => Promise<void>;
  onDeleteMcpServer: (id: string) => Promise<void>;
  onRefreshMcpServer: (id: string) => Promise<void>;
  onSyncAgyMcpServers: () => Promise<void>;
  onDiscoverMcpServers: () => Promise<DiscoveredMcpServer[]>;
  onImportMcpServer: (entry: DiscoveredMcpServer) => Promise<void>;
  onAddWatched: (spec: string, localPath?: string) => void;
  onRemoveWatched: (id: string) => void;
  onScanNow: () => Promise<void>;
  onAskRepo: (repo: string, prNumber: number | null) => void;
  onAskPrompt: (prompt: string) => void;
  onRefreshModels: () => Promise<void>;
  onCloseModal: () => void;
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

function formatDuration(ms: number) {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function formatCost(usd: number) {
  return usd > 0 && usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(3)}`;
}

function cleanPreview(text: string) {
  return text
    .replace(/[#*_`>~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function watchDotColor(s: WatchedTarget["status"]) {
  return s === "err"
    ? "var(--sig-err)"
    : s === "warn"
      ? "var(--sig-warn)"
      : s === "ok"
        ? "var(--sig-ok)"
        : "var(--ink-3)";
}

function traceDotColor(s: RunTrace["status"]) {
  return s === "ok"
    ? "var(--sig-ok)"
    : s === "running"
      ? "var(--sig-warn)"
      : s === "cancelled" || s === "interrupted"
        ? "var(--ink-3)"
        : "var(--sig-err)";
}

export function ContextSettingsSection({
  connectors,
  personalContext,
  mcpServers,
  watched,
  availableClis,
  models,
  traces,
  runtime,
  remote,
  onUpdateConnector,
  onSyncConnector,
  onSyncAllConnectors,
  onRunBriefingNow,
  onCreateMcpServer,
  onUpdateMcpServer,
  onDeleteMcpServer,
  onRefreshMcpServer,
  onSyncAgyMcpServers,
  onDiscoverMcpServers,
  onImportMcpServer,
  onAddWatched,
  onRemoveWatched,
  onScanNow,
  onAskRepo,
  onAskPrompt,
  onRefreshModels,
  onCloseModal,
}: ContextSettingsSectionProps) {
  const [syncingConnId, setSyncingConnId] = useState<string | null>(null);
  const [runningBriefing, setRunningBriefing] = useState(false);
  const [gmailQueryDraft, setGmailQueryDraft] = useState<string | null>(null);
  const [showGmailQuery, setShowGmailQuery] = useState(false);

  const [discoveredMcp, setDiscoveredMcp] = useState<DiscoveredMcpServer[]>([]);
  const [syncingAgyMcp, setSyncingAgyMcp] = useState(false);
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [mcpName, setMcpName] = useState("");
  const [mcpTransport, setMcpTransport] = useState<McpTransport>("http");
  const [mcpUrl, setMcpUrl] = useState("");
  const [mcpCmd, setMcpCmd] = useState("");
  const [expandedMcpId, setExpandedMcpId] = useState<string | null>(null);

  const [repoSpec, setRepoSpec] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [scanning, setScanning] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);

  const handleSyncAgyMcp = async () => {
    setSyncingAgyMcp(true);
    try {
      await onSyncAgyMcpServers();
      const list = await onDiscoverMcpServers();
      setDiscoveredMcp(list.filter((d) => !d.alreadyImported));
    } finally {
      setSyncingAgyMcp(false);
    }
  };

  const handleAddMcp = async (e: FormEvent) => {
    e.preventDefault();
    const name = mcpName.trim();
    if (!name) return;
    if (mcpTransport === "http") {
      if (!mcpUrl.trim()) return;
      await onCreateMcpServer({ name, transport: "http", url: mcpUrl.trim() });
    } else {
      const parts = mcpCmd.trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) return;
      await onCreateMcpServer({
        name,
        transport: "stdio",
        command: parts[0],
        args: parts.slice(1),
      });
    }
    setMcpName("");
    setMcpUrl("");
    setMcpCmd("");
    setShowAddMcp(false);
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

  const handleRefreshModels = async () => {
    setRefreshingModels(true);
    try {
      await onRefreshModels();
    } finally {
      setRefreshingModels(false);
    }
  };

  return (
    <div className="st-stack">
      {/* Personal Connectors: Google Calendar & Gmail */}
      <div className="st-block">
        <div className="st-block-head">
          <h3 className="st-block-title">Conectores personales</h3>
          <div className="st-row-actions">
            <button
              type="button"
              className="btn-outline st-mini-btn"
              disabled={runningBriefing}
              onClick={async () => {
                setRunningBriefing(true);
                try {
                  await onRunBriefingNow();
                } finally {
                  setTimeout(() => setRunningBriefing(false), 600);
                }
              }}
            >
              {runningBriefing ? "Generando…" : "Briefing"}
            </button>
            <button
              type="button"
              className="btn-ghost mono st-mini-btn"
              disabled={syncingConnId !== null}
              onClick={async () => {
                setSyncingConnId("all");
                try {
                  await onSyncAllConnectors();
                } finally {
                  setSyncingConnId(null);
                }
              }}
            >
              {syncingConnId === "all" ? "Sync…" : "Sincronizar"}
            </button>
          </div>
        </div>

        <div className="st-card-group">
          {connectors.map((c) => {
            const dotColor = !c.enabled
              ? "var(--ink-3)"
              : c.status === "ok"
                ? "var(--sig-ok)"
                : c.status === "syncing" || c.status === "warn"
                  ? "var(--sig-warn)"
                  : "var(--sig-err)";
            const isBusy = syncingConnId === c.id || c.status === "syncing";
            return (
              <div
                key={c.id}
                className={`st-goal-row${c.enabled ? "" : " is-muted"}`}
              >
                <div className="st-goal-top">
                  <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                    <span className="st-dot" style={{ background: dotColor }} />
                    <div className="st-list-main">
                      <div className="st-setting-label">{c.name}</div>
                      {c.config.accountHint && (
                        <div className="mono st-list-meta">{c.config.accountHint}</div>
                      )}
                    </div>
                  </div>
                  <div className="st-row-actions">
                    <select
                      value={c.syncIntervalMs}
                      title="Frecuencia de revisión automática"
                      aria-label={`Frecuencia de revisión de ${c.name}`}
                      onChange={(e) =>
                        void onUpdateConnector(c.id, {
                          syncIntervalMs: Number(e.target.value),
                        })
                      }
                      className="st-select mono st-select-compact"
                    >
                      <option value={900_000}>15m</option>
                      <option value={1_800_000}>30m</option>
                      <option value={3_600_000}>1h</option>
                      <option value={7_200_000}>2h</option>
                    </select>
                    <button
                      type="button"
                      className="btn-ghost mono st-icon-btn"
                      title="Sincronizar ahora"
                      disabled={!c.enabled || isBusy}
                      onClick={async () => {
                        setSyncingConnId(c.id);
                        try {
                          await onSyncConnector(c.id);
                        } finally {
                          setSyncingConnId(null);
                        }
                      }}
                    >
                      {isBusy ? "…" : "↻"}
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={c.enabled}
                      aria-label={`${c.enabled ? "Desactivar" : "Activar"} ${c.name}`}
                      className={`st-switch${c.enabled ? " is-on" : ""}`}
                      onClick={() => void onUpdateConnector(c.id, { enabled: !c.enabled })}
                    >
                      <span className="st-switch-thumb" />
                    </button>
                  </div>
                </div>

                <div className="st-connector-sub">
                  <span className="st-setting-desc">{c.summary}</span>
                  <span className="domain-pill mono">agy</span>
                </div>

                {c.id === "gmail" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <button
                      type="button"
                      className="btn-ghost mono st-mini-btn"
                      style={{ alignSelf: "flex-start", paddingLeft: 0, color: "var(--ink-3)" }}
                      onClick={() => {
                        setGmailQueryDraft(
                          c.config.gmailQuery ??
                            "is:unread newer_than:3d -category:promotions -category:social",
                        );
                        setShowGmailQuery((v) => !v);
                      }}
                    >
                      {showGmailQuery ? "Ocultar filtro" : "Filtro de búsqueda ▾"}
                    </button>
                    {showGmailQuery && (
                      <div className="st-form-controls">
                        <input
                          type="text"
                          className="st-input mono"
                          style={{ flex: 1, minWidth: 140 }}
                          value={
                            gmailQueryDraft ??
                            c.config.gmailQuery ??
                            "is:unread newer_than:3d -category:promotions -category:social"
                          }
                          onChange={(e) => setGmailQueryDraft(e.target.value)}
                          placeholder="is:unread"
                        />
                        <button
                          type="button"
                          className="btn-outline st-mini-btn"
                          onClick={async () => {
                            await onUpdateConnector("gmail", {
                              config: {
                                gmailQuery: gmailQueryDraft?.trim() || "is:unread",
                              },
                            });
                            setShowGmailQuery(false);
                          }}
                        >
                          Guardar
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {c.lastError && <div className="mono st-error-text">{c.lastError}</div>}
              </div>
            );
          })}
        </div>

        {/* Live Calendar & Gmail previews */}
        {personalContext.calendar.events.length > 0 && (
          <div className="st-preview-card">
            <div className="mono st-preview-head">
              Agenda próxima ({personalContext.calendar.events.length})
            </div>
            {personalContext.calendar.events.slice(0, 4).map((ev) => (
              <button
                key={ev.id}
                type="button"
                className="btn-ghost st-preview-item"
                onClick={() => {
                  onAskPrompt(
                    `Dame detalles y preparación para el evento "${ev.title}" (${ev.start}).`,
                  );
                  onCloseModal();
                }}
              >
                <span className="st-preview-title">{ev.title}</span>
                <span className="mono st-preview-time">
                  {ev.allDay ? ev.start.slice(5, 10) : formatShortTime(ev.start)}
                </span>
              </button>
            ))}
          </div>
        )}

        {personalContext.gmail.messages.length > 0 && (
          <div className="st-preview-card">
            <div className="mono st-preview-head">
              Gmail destacado ({personalContext.gmail.unreadCount} sin leer)
            </div>
            {personalContext.gmail.messages.slice(0, 4).map((m) => (
              <button
                key={m.id}
                type="button"
                className="btn-ghost st-preview-item is-col"
                onClick={() => {
                  onAskPrompt(
                    `Resumí el correo de ${m.from} con asunto "${m.subject}" y decime si conviene crear un borrador o pasarlo al Inbox.`,
                  );
                  onCloseModal();
                }}
              >
                <span
                  className="st-preview-title"
                  style={{ fontWeight: m.needsReply ? 500 : 400 }}
                >
                  {m.subject}
                </span>
                <span className="mono st-preview-sub">
                  {m.from}
                  {m.needsReply ? " · responder" : ""}
                </span>
                {m.reason && <span className="st-preview-reason">{m.reason}</span>}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* MCP Bridge Servers */}
      <div className="st-block">
        <div className="st-block-head">
          <h3 className="st-block-title">MCPs de agy ({mcpServers.length})</h3>
          <div className="st-row-actions">
            <button
              type="button"
              className="btn-ghost mono st-mini-btn"
              disabled={syncingAgyMcp}
              onClick={() => void handleSyncAgyMcp()}
            >
              {syncingAgyMcp ? "Sincronizando…" : "Sincronizar agy"}
            </button>
            <button
              type="button"
              className="btn-outline st-mini-btn"
              onClick={() => setShowAddMcp((v) => !v)}
            >
              {showAddMcp ? "Cerrar" : "+ MCP"}
            </button>
          </div>
        </div>

        <div className="st-card-group">
          {discoveredMcp.length > 0 && (
            <div className="st-goal-row" style={{ background: "var(--bg-soft)" }}>
              <div className="mono st-preview-head">MCPs detectados en esta PC</div>
              {discoveredMcp.map((d) => (
                <div key={`${d.source}-${d.name}`} className="st-goal-top">
                  <div className="st-list-main">
                    <span style={{ fontWeight: 500, color: "var(--ink-1)" }}>{d.name}</span>{" "}
                    <span className="mono st-list-meta">({d.transport})</span>
                  </div>
                  <button
                    type="button"
                    className="btn-outline st-mini-btn"
                    disabled={d.alreadyImported}
                    onClick={async () => {
                      await onImportMcpServer(d);
                      setDiscoveredMcp((prev) =>
                        prev.map((x) =>
                          x.name === d.name ? { ...x, alreadyImported: true } : x,
                        ),
                      );
                    }}
                  >
                    {d.alreadyImported ? "Importado ✓" : "Importar"}
                  </button>
                </div>
              ))}
            </div>
          )}

          {showAddMcp && (
            <form onSubmit={(e) => void handleAddMcp(e)} className="st-form-row">
              <div className="st-form-controls">
                <input
                  type="text"
                  className="st-input"
                  style={{ flex: 1, minWidth: 120 }}
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                  placeholder="Nombre (ej. rutina)"
                />
                <select
                  className="st-select mono"
                  value={mcpTransport}
                  onChange={(e) => setMcpTransport(e.target.value as McpTransport)}
                >
                  <option value="http">HTTP</option>
                  <option value="stdio">stdio</option>
                </select>
              </div>
              {mcpTransport === "http" ? (
                <input
                  type="text"
                  className="st-input mono"
                  value={mcpUrl}
                  onChange={(e) => setMcpUrl(e.target.value)}
                  placeholder="https://servidor.ejemplo/mcp"
                />
              ) : (
                <input
                  type="text"
                  className="st-input mono"
                  value={mcpCmd}
                  onChange={(e) => setMcpCmd(e.target.value)}
                  placeholder="npx -y @modelcontextprotocol/server-..."
                />
              )}
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button type="submit" className="btn-primary st-submit-btn">
                  Conectar MCP
                </button>
              </div>
            </form>
          )}

          {mcpServers.length === 0 ? (
            <div className="st-empty-row">
              Sin MCPs cargados todavía. Tocá <strong>Sincronizar agy</strong> para traer tus MCPs habilitados de agy o sumá uno con <strong>+ MCP</strong>.
            </div>
          ) : (
            mcpServers.map((s) => {
              const isOpen = expandedMcpId === s.id;
              const dot = !s.enabled
                ? "var(--ink-3)"
                : s.status === "ok"
                  ? "var(--sig-ok)"
                  : s.status === "syncing"
                    ? "var(--sig-warn)"
                    : "var(--sig-err)";
              return (
                <div key={s.id} className="st-goal-row">
                  <div className="st-goal-top">
                    <button
                      type="button"
                      className="btn-ghost st-mcp-trigger"
                      onClick={() => setExpandedMcpId(isOpen ? null : s.id)}
                    >
                      <span className="st-dot" style={{ background: dot }} />
                      <span className="st-setting-label">{s.name}</span>
                      <span className="mono st-list-meta">{s.tools.length} tools</span>
                    </button>
                    <div className="st-row-actions">
                      <button
                        type="button"
                        className="btn-ghost mono st-icon-btn"
                        title="Actualizar herramientas"
                        onClick={() => void onRefreshMcpServer(s.id)}
                      >
                        ↻
                      </button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={s.enabled}
                        aria-label={`${s.enabled ? "Desactivar" : "Activar"} ${s.name}`}
                        className={`st-switch${s.enabled ? " is-on" : ""}`}
                        onClick={() => void onUpdateMcpServer(s.id, { enabled: !s.enabled })}
                      >
                        <span className="st-switch-thumb" />
                      </button>
                      <button
                        type="button"
                        className="btn-ghost st-icon-btn"
                        title="Eliminar servidor MCP"
                        onClick={() => void onDeleteMcpServer(s.id)}
                      >
                        ✕
                      </button>
                    </div>
                  </div>

                  {s.lastError && <div className="mono st-error-text">{s.lastError}</div>}

                  {isOpen && s.tools.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4, paddingTop: 2 }}>
                      {s.tools.map((t) => (
                        <span
                          key={t.name}
                          className="domain-pill mono"
                          title={
                            t.readOnlyHint
                              ? `${t.description || t.name} (lectura automática)`
                              : `${t.description || t.name} (requiere aprobación)`
                          }
                        >
                          {t.name}
                          {!t.readOnlyHint ? "*" : ""}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* GitHub Watched Repos & PRs */}
      <div className="st-block">
        <div className="st-block-head">
          <h3 className="st-block-title">PRs y repos vigilados</h3>
          <button
            type="button"
            className="btn-ghost mono st-mini-btn"
            onClick={() => void handleManualScan()}
          >
            {scanning ? "Escaneando..." : "Escanear ahora"}
          </button>
        </div>

        <div className="st-card-group">
          {watched.length === 0 ? (
            <div className="st-empty-row">
              Todavía no hay repos vigilados. Agrega uno abajo en formato{" "}
              <code className="inline-code">owner/repo</code> o{" "}
              <code className="inline-code">owner/repo#18</code>.
            </div>
          ) : (
            watched.map((w) => (
              <div key={w.id} className="st-list-row">
                <button
                  type="button"
                  className="btn-ghost st-watched-btn"
                  onClick={() => {
                    onAskRepo(w.repo, w.prNumber);
                    onCloseModal();
                  }}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <span className="st-dot" style={{ background: watchDotColor(w.status) }} />
                    <span className="st-preview-title">{w.repo}</span>
                    {w.prNumber !== null && (
                      <span className="mono st-list-meta">#{w.prNumber}</span>
                    )}
                  </span>
                  <span className="st-setting-desc" style={{ flexShrink: 0 }}>
                    {w.note}
                  </span>
                </button>
                <button
                  type="button"
                  className="btn-ghost st-icon-btn"
                  title="Dejar de vigilar"
                  onClick={() => onRemoveWatched(w.id)}
                >
                  ✕
                </button>
              </div>
            ))
          )}

          <form onSubmit={handleAddWatch} className="st-form-row">
            <input
              type="text"
              className="st-input mono"
              value={repoSpec}
              onChange={(e) => setRepoSpec(e.target.value)}
              placeholder="owner/repo o owner/repo#18"
            />
            <div className="st-form-controls">
              <input
                type="text"
                className="st-input mono"
                style={{ flex: 1, minWidth: 140 }}
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                placeholder="Ruta local opcional (para git worktree)"
              />
              <button type="submit" className="btn-primary st-submit-btn">
                Vigilar
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Local CLIs */}
      <div className="st-block">
        <div className="st-block-head">
          <h3 className="st-block-title">CLIs locales detectadas</h3>
          <button
            type="button"
            className="btn-ghost mono st-mini-btn"
            disabled={refreshingModels}
            onClick={() => void handleRefreshModels()}
          >
            {refreshingModels ? "Actualizando..." : "Actualizar modelos"}
          </button>
        </div>

        <div className="st-card-group st-cli-grid mono">
          {Object.entries(availableClis).map(([bin, ok]) => {
            const cat = isProviderId(bin) ? models[bin] : undefined;
            return (
              <div key={bin} className="st-cli-item">
                <span style={{ color: "var(--ink-2)" }}>{bin}</span>
                <span style={{ color: ok ? "var(--sig-ok)" : "var(--ink-3)" }}>
                  {ok ? (cat ? `${cat.models.length} mod.` : "listo") : "no hallado"}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Observability: Recent Run Traces */}
      <div className="st-block">
        <div className="st-block-head">
          <h3 className="st-block-title">Trazas recientes ({traces.length})</h3>
          <span className="mono st-setting-desc">
            hoy {formatCost(runtime.todayCostUsd)}
          </span>
        </div>

        <div className="st-card-group">
          {traces.length === 0 ? (
            <div className="st-empty-row">Aún no hay ejecuciones registradas.</div>
          ) : (
            traces.slice(0, 15).map((tr) => (
              <div key={tr.id} className="st-trace-row">
                <div className="mono st-trace-top">
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 7, color: "var(--ink-1)" }}>
                    <span className="st-dot" style={{ background: traceDotColor(tr.status) }} />
                    {tr.kind} · {tr.trigger}
                  </span>
                  <span style={{ color: "var(--ink-3)" }}>
                    {formatDuration(tr.durationMs)}
                    {tr.costUsd !== null ? ` · ${formatCost(tr.costUsd)}` : ""}
                  </span>
                </div>
                {(tr.provider || tr.inputTokens !== null) && (
                  <div className="mono st-list-meta">
                    {tr.provider ? `${tr.provider}/${tr.model ?? ""}` : ""}
                    {tr.inputTokens !== null
                      ? ` · ${tr.inputTokens.toLocaleString()} in / ${(tr.outputTokens ?? 0).toLocaleString()} out`
                      : ""}
                  </div>
                )}
                {tr.summary && (
                  <div className="st-trace-summary">{cleanPreview(tr.summary)}</div>
                )}
              </div>
            ))
          )}
        </div>

        <div className="st-card-group mono st-daemon-meta">
          <div className="st-daemon-meta-row">
            <span>Daemon</span>
            <span style={{ color: "var(--ink-2)" }}>{remote.localUrl}</span>
          </div>
          <div className="st-daemon-meta-row">
            <span>Tailscale</span>
            <span style={{ color: "var(--ink-2)" }}>
              {remote.enabled ? remote.tailscaleUrl ?? "esperando IP 100.x" : "solo local"}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
