import type {
  ConnectorId,
  ConnectorState,
  DiscoveredMcpServer,
  McpServerState,
  McpToolInfo,
  PendingAction,
} from "@agente-proactivo/shared";
import type { DaemonRuntimeConfig } from "../config";
import type { Store } from "../db";
import type { EventHub } from "../events";
import type { Proactivity } from "../runtime/proactivity";
import {
  detectCalendarAlerts,
  detectGmailAlerts,
  executeGoogleAction,
  syncGmail,
  syncGoogleCalendar,
  type CalendarAlert,
  type GmailAlert,
} from "./google-bridge";
import {
  discoverLocalMcpServers,
  fetchMcpServerTools,
  invokeAgyMcpTool,
  invokeMcpServerTool,
} from "./mcp-client";

const MAX_SEEN_KEYS = 300;

export class ConnectorManager {
  private proactivity?: Proactivity;
  private threadCursor = 0;

  setProactivity(engine: Proactivity) {
    this.proactivity = engine;
  }
  private timer: ReturnType<typeof setInterval> | null = null;
  private syncingConnectors = new Map<
    ConnectorId,
    Promise<ConnectorState | null>
  >();
  private refreshingMcp = new Map<string, Promise<McpServerState | null>>();
  private onCalendarAlert?: (alert: CalendarAlert) => Promise<void> | void;
  private onGmailAlert?: (alert: GmailAlert) => Promise<void> | void;
  private getUserContext?: () => string;

  constructor(
    private readonly store: Store,
    private readonly events: EventHub,
    private readonly runtime: DaemonRuntimeConfig,
  ) {}

  attachHandlers(handlers: {
    onCalendarAlert?: (alert: CalendarAlert) => Promise<void> | void;
    onGmailAlert?: (alert: GmailAlert) => Promise<void> | void;
    getUserContext?: () => string;
  }): void {
    this.onCalendarAlert = handlers.onCalendarAlert;
    this.onGmailAlert = handlers.onGmailAlert;
    this.getUserContext = handlers.getUserContext;
  }

  start(): void {
    if (this.timer) return;
    // Check every 60s for due syncs and zero-cost upcoming calendar reminders
    this.timer = setInterval(() => {
      void this.tick();
    }, 60_000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private loadSeenKeys(): Set<string> {
    const snap = this.store.getConnectorSnapshot<{ keys?: string[] }>(
      "notified_keys",
    );
    return new Set(Array.isArray(snap?.payload?.keys) ? snap.payload.keys : []);
  }

  private saveSeenKeys(keys: Set<string>): void {
    const list = Array.from(keys).slice(-MAX_SEEN_KEYS);
    this.store.setConnectorSnapshot("notified_keys", { keys: list });
  }

  private isOverBudget(): boolean {
    const cfg = this.store.getConfig();
    if (cfg.dailyBudgetUsd <= 0) return false;
    return this.store.getTodayCostUsd() >= cfg.dailyBudgetUsd;
  }

  async tick(now = new Date()): Promise<void> {
    if (this.store.isClosed()) return;
    const cfg = this.store.getConfig();
    if (cfg.paused) return;

    // 1. Zero-cost local check against cached calendar snapshot (upcoming meetings)
    await this.evaluateCalendarAlerts(now);

    // 2. Check due remote connector syncs
    if (this.isOverBudget()) return;
    const connectors = this.store.listConnectors();
    for (const conn of connectors) {
      if (!conn.enabled) continue;
      if (this.syncingConnectors.has(conn.id)) continue;

      const lastMs = conn.lastSyncAt ? Date.parse(conn.lastSyncAt) : 0;
      const due = !lastMs || now.getTime() - lastMs >= conn.syncIntervalMs;
      if (due) {
        void this.syncConnector(conn.id, { trigger: "connector" });
      }
    }
  }

  async evaluateCalendarAlerts(now = new Date()): Promise<CalendarAlert[]> {
    const ctx = this.store.getPersonalContextSnapshot();
    if (ctx.calendar.events.length === 0 && ctx.calendar.conflicts.length === 0) {
      return [];
    }
    const seen = this.loadSeenKeys();
    const alerts = detectCalendarAlerts(
      ctx.calendar.events,
      ctx.calendar.conflicts,
      seen,
      now,
    );
    if (alerts.length === 0) return [];

    for (const alert of alerts) {
      seen.add(alert.dedupKey);
    }
    this.saveSeenKeys(seen);

    for (const alert of alerts) {
      await this.onCalendarAlert?.(alert);
    }
    return alerts;
  }

  async syncConnector(
    id: ConnectorId,
    opts: { trigger?: "manual" | "connector" | "briefing"; silent?: boolean } = {},
  ): Promise<ConnectorState | null> {
    if (this.store.isClosed()) return null;
    const inflight = this.syncingConnectors.get(id);
    if (inflight) return inflight;

    const conn = this.store.getConnector(id);
    if (!conn) return null;

    const promise = this.runConnectorSync(id, conn, opts).finally(() => {
      this.syncingConnectors.delete(id);
    });
    this.syncingConnectors.set(id, promise);
    return promise;
  }

  private async runConnectorSync(
    id: ConnectorId,
    conn: ConnectorState,
    opts: { trigger?: "manual" | "connector" | "briefing"; silent?: boolean },
  ): Promise<ConnectorState | null> {
    this.store.updateConnector(id, { status: "syncing", lastError: null });
    this.events.emit({
      type: "connectors.updated",
      data: this.store.listConnectors(),
    });

    const trace = this.store.createTrace({
      kind: "connector",
      trigger: opts.trigger ?? "manual",
      surface: "system",
      summary: `Sincronizando ${conn.name} (${conn.transport})`,
    });
    this.events.emit({ type: "trace.updated", data: trace });

    const startedAt = Date.now();
    try {
      if (id === "gcalendar") {
        const res = await syncGoogleCalendar(conn, {
          demoMode: this.runtime.demoMode,
          cwd: this.runtime.orchestratorDir,
        });
        if (this.store.isClosed()) return null;
        this.store.setConnectorSnapshot("calendar", {
          events: res.events,
          conflicts: res.conflicts,
        });
        const updated = this.store.updateConnector(id, {
          status: "ok",
          lastSyncAt: new Date().toISOString(),
          lastError: null,
          summary: res.summary,
          config: res.account ? { accountHint: res.account } : undefined,
        })!;
        this.events.emit({
          type: "connectors.updated",
          data: this.store.listConnectors(),
        });
        this.events.emit({
          type: "personalContext.updated",
          data: this.store.getPersonalContextSnapshot(),
        });
        const doneTrace = this.store.finishTrace(trace.id, {
          status: "ok",
          durationMs: Date.now() - startedAt,
          summary: `Google Calendar: ${res.summary}`,
        });
        if (doneTrace) this.events.emit({ type: "trace.updated", data: doneTrace });

        if (!opts.silent) {
          await this.evaluateCalendarAlerts(new Date());
        }
        return updated;
      }

      // gmail
      const engine = this.proactivity;
      const allThreads = engine?.commitments.trackedThreads() ?? [];
      const start = this.threadCursor % Math.max(1, allThreads.length);
      const threads = allThreads.slice(start).concat(allThreads.slice(0,start)).slice(0,12);
      const scanSent = engine?.attention.settings.scanSent ?? false;
      const res = await syncGmail(conn, {
        demoMode: this.runtime.demoMode,
        cwd: this.runtime.orchestratorDir,
        userContext: this.getUserContext?.(),
        tracking: {threads, scanSent},
      });
      if (this.store.isClosed()) return null;
      this.threadCursor = start + threads.length;
      const previousIds = new Set(this.store.getPersonalContextSnapshot().gmail.messages.map(m => m.id));
      this.store.setConnectorSnapshot("gmail", {
        messages: res.messages,
        unreadCount: res.unreadCount,
      });
      const updated = this.store.updateConnector(id, {
        status: "ok",
        lastSyncAt: new Date().toISOString(),
        lastError: null,
        summary: res.summary,
        config: res.account ? { accountHint: res.account } : undefined,
      })!;
      this.events.emit({
        type: "connectors.updated",
        data: this.store.listConnectors(),
      });
      this.events.emit({
        type: "personalContext.updated",
        data: this.store.getPersonalContextSnapshot(),
      });

      const doneTrace = this.store.finishTrace(trace.id, {
        status: "ok",
        durationMs: Date.now() - startedAt,
        summary: `Gmail: ${res.summary}`,
      });
      if (doneTrace) this.events.emit({ type: "trace.updated", data: doneTrace });

      if (engine && !this.store.getConfig().paused) {
        const includeSent = scanSent && engine.attention.settings.scanSent;
        const evidence = (res.evidence ?? []).filter(fact => includeSent || threads.includes(fact.threadId));
        engine.commitments.observeMail(res.messages, evidence, includeSent);
        for (const m of res.messages) {
          if (previousIds.has(m.id)) continue;
          engine.dispatch({
            trigger:"gmail.received", key:m.id, title:m.subject,
            sender:m.from.match(/[^\s<>@]+@[^\s<>@]+/)?.[0], detail:`${m.from} · ${m.snippet}`,
          });
        }
      }
      if (!opts.silent) {
        const seen = this.loadSeenKeys();
        const alerts = detectGmailAlerts(res.messages, seen);
        if (alerts.length > 0) {
          for (const a of alerts) seen.add(a.dedupKey);
          this.saveSeenKeys(seen);
          // Cap proactive noise to top 2 newly arrived high-signal emails per sync
          for (const a of alerts.slice(0, 2)) {
            await this.onGmailAlert?.(a);
          }
        }
      }
      return updated;
    } catch (err) {
      if (this.store.isClosed()) return null;
      const msg = err instanceof Error ? err.message : String(err);
      const updated = this.store.updateConnector(id, {
        status: "err",
        lastError: msg.slice(0, 280),
        summary: "error de sincronización",
      })!;
      this.events.emit({
        type: "connectors.updated",
        data: this.store.listConnectors(),
      });
      const errTrace = this.store.finishTrace(trace.id, {
        status: "error",
        durationMs: Date.now() - startedAt,
        error: msg.slice(0, 300),
      });
      if (errTrace) this.events.emit({ type: "trace.updated", data: errTrace });
      return updated;
    }
  }

  async syncAllEnabled(opts: {
    trigger?: "manual" | "connector" | "briefing";
    silent?: boolean;
  } = {}): Promise<ConnectorState[]> {
    const enabled = this.store.listConnectors().filter((c) => c.enabled);
    await Promise.all(
      enabled.map((c) => this.syncConnector(c.id, opts).catch(() => null)),
    );
    return this.store.listConnectors();
  }

  // ==================== MCP BRIDGE ====================

  async discoverLocalMcp(): Promise<DiscoveredMcpServer[]> {
    return discoverLocalMcpServers(this.store.listMcpServers(), {
      demoMode: this.runtime.demoMode,
    });
  }

  /**
   * Automatically imports enabled MCP servers configured in `agy` and refreshes
   * their tool catalogs so the agent can use them immediately across providers.
   */
  async syncAgyMcpServers(): Promise<McpServerState[]> {
    if (this.store.isClosed()) return [];
    const discovered = await this.discoverLocalMcp();
    const agyEntries = discovered.filter((d) => d.source === "agy");

    const toRefresh: string[] = [];
    for (const entry of agyEntries) {
      const existing = this.store.findMcpServerByName(entry.name);
      if (!existing) {
        const created = this.store.createMcpServer({
          name: entry.name,
          transport: entry.transport,
          url: entry.url,
          command: entry.command,
          args: entry.args,
          enabled: true,
          autoApproveReadOnly: true,
        });
        toRefresh.push(created.id);
      } else {
        const changed =
          existing.transport !== entry.transport ||
          existing.url !== entry.url ||
          existing.command !== entry.command ||
          JSON.stringify(existing.args) !== JSON.stringify(entry.args);
        if (changed) {
          this.store.updateMcpServer(existing.id, {
            transport: entry.transport,
            url: entry.url,
            command: entry.command,
            args: entry.args,
          });
        }
        if (existing.enabled) {
          toRefresh.push(existing.id);
        }
      }
    }

    if (toRefresh.length > 0 && !this.store.isClosed()) {
      this.events.emit({
        type: "mcp.updated",
        data: this.store.listMcpServers(),
      });
      if (!this.runtime.demoMode) {
        await Promise.all(
          toRefresh.map((id) => this.refreshMcpServer(id).catch(() => null)),
        );
      }
    }

    return this.store.listMcpServers();
  }

  /**
   * Builds `agy` `--settings` permission allow rules for all enabled read-only
   * MCP tools so headless `agy` orchestrator and thread turns can invoke them
   * directly without auto-denying read operations.
   */
  getAgyMcpAllowRules(): string[] {
    const rules = new Set<string>();
    for (const srv of this.store.listMcpServers()) {
      if (!srv.enabled || !srv.autoApproveReadOnly) continue;
      for (const tool of srv.tools) {
        if (tool.readOnlyHint) {
          rules.add(`mcp(${srv.name}/${tool.name})`);
        }
      }
    }
    return Array.from(rules);
  }

  async refreshMcpServer(id: string): Promise<McpServerState | null> {
    if (this.store.isClosed()) return null;
    const inflight = this.refreshingMcp.get(id);
    if (inflight) return inflight;

    const srv = this.store.getMcpServer(id);
    if (!srv) return null;

    const promise = (async (): Promise<McpServerState | null> => {
      this.store.updateMcpServer(id, { status: "syncing", lastError: null });
      this.events.emit({
        type: "mcp.updated",
        data: this.store.listMcpServers(),
      });

      try {
        const tools = await fetchMcpServerTools(srv);
        if (this.store.isClosed()) return null;
        const updated = this.store.updateMcpServer(id, {
          status: "ok",
          tools,
          lastSyncAt: new Date().toISOString(),
          lastError: null,
        })!;
        this.events.emit({
          type: "mcp.updated",
          data: this.store.listMcpServers(),
        });
        return updated;
      } catch (err) {
        if (this.store.isClosed()) return null;
        const rawMsg = err instanceof Error ? err.message : String(err);
        const msg = /401|403|unauthorized/i.test(rawMsg)
          ? "Requiere iniciar sesión / autenticar este servidor MCP en agy (HTTP 401/403)."
          : rawMsg;
        const updated = this.store.updateMcpServer(id, {
          status: "err",
          lastError: msg.slice(0, 280),
        })!;
        this.events.emit({
          type: "mcp.updated",
          data: this.store.listMcpServers(),
        });
        return updated;
      }
    })().finally(() => {
      this.refreshingMcp.delete(id);
    });

    this.refreshingMcp.set(id, promise);
    return promise;
  }

  resolveMcpTool(
    serverRef: string,
    toolName: string,
  ): { server: McpServerState; tool: McpToolInfo | null } | null {
    const refLower = serverRef.trim().toLowerCase();
    const all = this.store.listMcpServers();
    const srv =
      this.store.getMcpServer(serverRef) ??
      this.store.findMcpServerByName(serverRef) ??
      all.find((s) => {
        const nameLower = s.name.toLowerCase();
        return (
          nameLower.endsWith(`_${refLower}`) ||
          nameLower.startsWith(`${refLower}_`)
        );
      }) ??
      null;
    if (!srv) return null;
    const tool =
      srv.tools.find((t) => t.name === toolName) ??
      srv.tools.find((t) => t.name.toLowerCase() === toolName.toLowerCase()) ??
      null;
    return { server: srv, tool };
  }

  async callMcpTool(
    serverRef: string,
    toolName: string,
    args: Record<string, unknown> = {},
  ): Promise<{ ok: boolean; text: string; serverName: string }> {
    const resolved = this.resolveMcpTool(serverRef, toolName);
    if (!resolved) {
      return {
        ok: false,
        text: `Servidor MCP no encontrado: ${serverRef}`,
        serverName: serverRef,
      };
    }
    const { server } = resolved;
    if (!server.enabled) {
      return {
        ok: false,
        text: `El servidor MCP "${server.name}" está desactivado.`,
        serverName: server.name,
      };
    }

    const trace = this.store.createTrace({
      kind: "connector",
      trigger: "connector",
      surface: "system",
      summary: `MCP ${server.name}.${toolName}`,
    });
    this.events.emit({ type: "trace.updated", data: trace });

    const startedAt = Date.now();
    try {
      let res: { text: string; isError: boolean };
      try {
        res = await invokeMcpServerTool(server, toolName, args);
      } catch (directErr) {
        const directMsg =
          directErr instanceof Error ? directErr.message : String(directErr);
        if (
          /401|403|unauthorized/i.test(directMsg) &&
          !this.runtime.demoMode &&
          Bun.which("agy")
        ) {
          res = await invokeAgyMcpTool(server.name, toolName, args, {
            cwd: this.runtime.orchestratorDir,
          });
        } else {
          throw directErr;
        }
      }
      if (this.store.isClosed()) {
        return { ok: !res.isError, text: res.text, serverName: server.name };
      }
      const doneTrace = this.store.finishTrace(trace.id, {
        status: res.isError ? "error" : "ok",
        durationMs: Date.now() - startedAt,
        summary: `MCP ${server.name}.${toolName}`,
        error: res.isError ? res.text.slice(0, 300) : null,
      });
      if (doneTrace) this.events.emit({ type: "trace.updated", data: doneTrace });
      return { ok: !res.isError, text: res.text, serverName: server.name };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.store.isClosed()) {
        const errTrace = this.store.finishTrace(trace.id, {
          status: "error",
          durationMs: Date.now() - startedAt,
          error: msg.slice(0, 300),
        });
        if (errTrace) this.events.emit({ type: "trace.updated", data: errTrace });
      }
      return { ok: false, text: msg, serverName: server.name };
    }
  }

  // ==================== GOVERNED ACTION EXECUTION ====================

  async executeDraft(payload: Record<string, unknown>): Promise<{ ok: boolean; text: string }> {
    return executeGoogleAction("gmail_draft", payload, {
      demoMode: this.runtime.demoMode,
      cwd: this.runtime.orchestratorDir,
    });
  }

  async executeApprovedAction(action: PendingAction): Promise<{ ok: boolean; text: string }> {
    if (action.kind === "mcp_call") {
      const serverRef = String(action.payload.server ?? action.payload.serverId ?? "");
      const toolName = String(action.payload.tool ?? "");
      const args =
        action.payload.args && typeof action.payload.args === "object"
          ? (action.payload.args as Record<string, unknown>)
          : {};
      const res = await this.callMcpTool(serverRef, toolName, args);
      return { ok: res.ok, text: res.text };
    }

    const connectorId: ConnectorId = action.kind.startsWith("gcalendar")
      ? "gcalendar"
      : "gmail";
    const conn = this.store.getConnector(connectorId);
    const res = await executeGoogleAction(action.kind, action.payload, {
      demoMode: this.runtime.demoMode,
      cwd: this.runtime.orchestratorDir,
    });

    // Refresh the affected connector snapshot after a successful external mutation
    if (res.ok && conn?.enabled) {
      void this.syncConnector(connectorId, { trigger: "connector", silent: true });
    }
    return res;
  }

  // ==================== ORCHESTRATOR CONTEXT FORMATTER ====================

  formatContextForOrchestrator(): string {
    const connectors = this.store.listConnectors();
    const ctx = this.store.getPersonalContextSnapshot();
    const mcpServers = this.store.listMcpServers().filter((s) => s.enabled);

    const lines: string[] = [];

    const connSummary = connectors
      .map(
        (c) =>
          `${c.name} [${c.enabled ? `${c.status} · agy` : "desactivado"}]: ${c.summary}`,
      )
      .join(" | ");
    lines.push(`Conectores: ${connSummary}`);

    if (ctx.calendar.events.length > 0) {
      const topEvents = ctx.calendar.events.slice(0, 10).map((e) => {
        const when = e.allDay ? e.start.slice(0, 10) : e.start.slice(0, 16).replace("T", " ");
        const loc = e.location ? ` (${e.location})` : "";
        return `${when} ${e.title}${loc}`;
      });
      lines.push(`Agenda próxima (${ctx.calendar.events.length}): ${topEvents.join("; ")}`);
    } else {
      lines.push("Agenda próxima: sin eventos cargados");
    }

    if (ctx.calendar.conflicts.length > 0) {
      lines.push(
        `Conflictos horarios: ${ctx.calendar.conflicts
          .map((c) => `${c.eventA} vs ${c.eventB}`)
          .join("; ")}`,
      );
    }

    if (ctx.gmail.messages.length > 0) {
      const topMails = ctx.gmail.messages.slice(0, 8).map((m) => {
        const tags = [
          m.needsReply ? "responder" : "",
          m.important ? "clave" : "",
        ]
          .filter(Boolean)
          .join(",");
        const why = m.reason ? ` — ${m.reason}` : "";
        return `[${m.id}] ${m.from}: "${m.subject}"${tags ? ` (${tags})` : ""}${why}`;
      });
      lines.push(
        `Gmail (${ctx.gmail.unreadCount} sin leer): ${topMails.join("; ")}`,
      );
    } else {
      lines.push("Gmail: sin correos cargados");
    }

    if (mcpServers.length > 0) {
      const mcpLines = mcpServers.map((s) => {
        if (s.tools.length === 0) return `${s.name} (${s.transport}, sin herramientas sincronizadas)`;
        const ordered = [
          ...s.tools.filter((t) => t.readOnlyHint),
          ...s.tools.filter((t) => !t.readOnlyHint),
        ];
        const toolList = ordered
          .slice(0, 24)
          .map((t) => `${t.name}${t.readOnlyHint ? "" : "*"}`)
          .join(", ");
        const extra = ordered.length > 24 ? ` (+${ordered.length - 24})` : "";
        return `${s.name}: ${toolList}${extra}`;
      });
      lines.push(
        `Servidores MCP (* = requiere aprobación): ${mcpLines.join(" | ")}`,
      );
    } else {
      lines.push("Servidores MCP: ninguno conectado todavía");
    }

    return lines.join("\n");
  }
}
