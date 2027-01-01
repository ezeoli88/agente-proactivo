import { Database } from "bun:sqlite";
import { Preferences } from "./runtime/preferences";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createEmptyPersonalContext,
  findModelOption,
  isConnectorId,
  isConnectorTransport,
  isLifeDomain,
  isMcpTransport,
  isProviderId,
  isTaskPriority,
  isTaskSource,
  isTaskStatus,
  normalizeEffortForModel,
  type AgentGoal,
  type AgentNotification,
  type AlertInteraction,
  type AgentSchedule,
  type AgentThread,
  type BotConfig,
  type CalendarConflict,
  type CalendarEventSummary,
  type ConnectorConfig,
  type ConnectorHealth,
  type ConnectorId,
  type ConnectorState,
  type ConnectorTransport,
  type DecisionCard,
  type EffortLevel,
  type GmailMessageSummary,
  type GoalStatus,
  type LifeDomain,
  type McpServerState,
  type McpToolInfo,
  type McpTransport,
  type MemorySignal,
  type MobileInstallCard,
  type ModelCatalogMap,
  type NotificationKind,
  type OrchestratorActionResult,
  type OrchestratorMessage,
  type PendingAction,
  type PendingActionKind,
  type PendingActionStatus,
  type PersonalContextSnapshot,
  type PersonalTask,
  type ProviderId,
  type RunTrace,
  type ScheduleAction,
  type ScheduleKind,
  type ScheduleOrigin,
  type SphereFinish,
  type SurfaceId,
  type TaskPriority,
  type TaskSource,
  type TaskStatus,
  type UiCard,
  type ThemeMode,
  type ThreadChatEntry,
  type ThreadStatus,
  type ThreadStep,
  type TraceKind,
  type TraceStatus,
  type TraceTrigger,
  type WatchedTarget,
  type WatchHealth,
} from "@agente-proactivo/shared";

function nowIso(): string {
  return new Date().toISOString();
}

export function generateRemoteToken(): string {
  return `ap_ts_${randomBytes(18).toString("hex")}`;
}

export class Store {
  readonly db: Database;
  readonly preferences: Preferences;
  traceDemo = false;
  private closed = false;
  private configCache: BotConfig | null = null;

  constructor(dbPath: string) {
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA temp_store = MEMORY;");
    this.db.exec("PRAGMA cache_size = -16000;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
    this.preferences = new Preferences(this.db);
    this.ensureDefaults();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS preference_profile(
        id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS planning_preferences(
        key TEXT PRIMARY KEY, data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS daily_plans(
        day TEXT PRIMARY KEY, data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS missions (
        id TEXT PRIMARY KEY,
        updated_at TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS verified_solutions (
        id TEXT PRIMARY KEY,
        repo TEXT NOT NULL,
        mission_id TEXT NOT NULL,
        command TEXT NOT NULL,
        diagnosis TEXT NOT NULL,
        solution TEXT NOT NULL,
        verified_at TEXT NOT NULL,
        UNIQUE(repo, command, diagnosis)
      );
      CREATE INDEX IF NOT EXISTS solutions_by_repo ON verified_solutions(repo,verified_at);
      CREATE TABLE IF NOT EXISTS bot_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        name TEXT NOT NULL,
        finish TEXT NOT NULL,
        theme TEXT NOT NULL DEFAULT 'dark',
        paused INTEGER NOT NULL DEFAULT 0,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        effort TEXT NOT NULL,
        thread_use_main_model INTEGER NOT NULL DEFAULT 1,
        thread_provider TEXT NOT NULL DEFAULT 'claude',
        thread_model TEXT NOT NULL DEFAULT 'opus',
        thread_effort TEXT NOT NULL DEFAULT 'high',
        orchestrator_session_id TEXT,
        orchestrator_session_provider TEXT,
        poll_interval_ms INTEGER NOT NULL DEFAULT 120000,
        max_concurrent_threads INTEGER NOT NULL DEFAULT 3,
        daily_budget_usd REAL NOT NULL DEFAULT 0,
        tailscale_enabled INTEGER NOT NULL DEFAULT 0,
        remote_token TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS watched_targets (
        id TEXT PRIMARY KEY,
        repo TEXT NOT NULL,
        pr_number INTEGER,
        local_path TEXT,
        status TEXT NOT NULL DEFAULT 'unknown',
        note TEXT NOT NULL DEFAULT 'observando',
        last_sha TEXT,
        last_checked_at TEXT,
        etag TEXT,
        snapshot_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        goal_id TEXT,
        title TEXT NOT NULL,
        repo TEXT,
        pr_number INTEGER,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        effort TEXT NOT NULL,
        branch TEXT NOT NULL,
        worktree_path TEXT,
        status TEXT NOT NULL,
        pending_cmd TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS thread_steps (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        tool TEXT NOT NULL,
        arg TEXT NOT NULL,
        output TEXT NOT NULL DEFAULT '',
        diff_add INTEGER,
        diff_del INTEGER,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS thread_chat (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        step_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS orchestrator_messages (
        id TEXT PRIMARY KEY,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        follow_up_text TEXT,
        thread_id TEXT,
        goal_id TEXT,
        surface TEXT,
        decision_card_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        success_criteria TEXT NOT NULL DEFAULT '',
        domain TEXT NOT NULL DEFAULT 'personal',
        repo TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        progress_note TEXT NOT NULL DEFAULT '',
        cadence_minutes INTEGER NOT NULL DEFAULT 1440,
        last_checked_at TEXT,
        next_check_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS personal_tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        domain TEXT NOT NULL DEFAULT 'personal',
        priority TEXT NOT NULL DEFAULT 'normal',
        status TEXT NOT NULL DEFAULT 'open',
        due_at TEXT,
        reminded_at TEXT,
        source TEXT NOT NULL DEFAULT 'user',
        source_ref TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS opportunity_events (
        event_id TEXT PRIMARY KEY, repo TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS opportunities (
        id TEXT PRIMARY KEY, pattern TEXT UNIQUE NOT NULL, data TEXT NOT NULL,
        status TEXT NOT NULL, last_seen TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS automation_rules (
        id TEXT PRIMARY KEY, draft TEXT NOT NULL,
        enabled INTEGER NOT NULL, last_run_at TEXT
      );
      CREATE TABLE IF NOT EXISTS automation_runs (
        rule_id TEXT NOT NULL, event_key TEXT NOT NULL, name TEXT NOT NULL,
        status TEXT NOT NULL, result TEXT NOT NULL, at TEXT NOT NULL,
        PRIMARY KEY(rule_id, event_key)
      );
      CREATE TABLE IF NOT EXISTS commitments (
        id TEXT PRIMARY KEY, source_ref TEXT UNIQUE NOT NULL,
        kind TEXT NOT NULL, title TEXT NOT NULL, origin TEXT NOT NULL,
        evidence TEXT NOT NULL, due_at TEXT NOT NULL, observed_at TEXT NOT NULL,
        thread_id TEXT, message_id TEXT, dismissed INTEGER NOT NULL DEFAULT 0,
        resolution TEXT,
        task_id TEXT UNIQUE REFERENCES personal_tasks(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS focus_state (
        id INTEGER PRIMARY KEY CHECK(id = 1), settings TEXT NOT NULL, scores TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deferred_alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT NOT NULL, release_at TEXT
      );
      CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'system',
        thread_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connectors (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        transport TEXT NOT NULL DEFAULT 'agy_plugin',
        status TEXT NOT NULL DEFAULT 'disabled',
        sync_interval_ms INTEGER NOT NULL DEFAULT 1800000,
        last_sync_at TEXT,
        last_error TEXT,
        summary TEXT NOT NULL DEFAULT 'sin sincronizar',
        config_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        transport TEXT NOT NULL DEFAULT 'http',
        url TEXT,
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        headers_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        auto_approve_read_only INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'disabled',
        tools_json TEXT NOT NULL DEFAULT '[]',
        last_sync_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connector_snapshots (
        key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pending_actions (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        result_text TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        action TEXT NOT NULL DEFAULT 'orchestrator_prompt',
        prompt TEXT NOT NULL DEFAULT '',
        cron_expr TEXT,
        next_run_at TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL DEFAULT 'user',
        goal_id TEXT,
        last_run_at TEXT,
        last_status TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_signals (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        processed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS run_traces (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        trigger TEXT NOT NULL,
        surface TEXT NOT NULL DEFAULT 'system',
        provider TEXT,
        model TEXT,
        effort TEXT,
        thread_id TEXT,
        goal_id TEXT,
        schedule_id TEXT,
        status TEXT NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER,
        output_tokens INTEGER,
        cost_usd REAL,
        summary TEXT NOT NULL DEFAULT '',
        error TEXT,
        created_at TEXT NOT NULL,
        finished_at TEXT
      );
    `);

    this.ensureIncrementalColumns();
    if (!this.getTableColumns("run_traces").has("simulated"))
      this.db.exec("ALTER TABLE run_traces ADD COLUMN simulated INTEGER NOT NULL DEFAULT 0");
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS traces_in_period ON run_traces(created_at);
      CREATE INDEX IF NOT EXISTS idx_run_traces_kind_status ON run_traces(kind, status, finished_at);
      CREATE INDEX IF NOT EXISTS idx_thread_steps_thread_id ON thread_steps(thread_id);
      CREATE INDEX IF NOT EXISTS idx_thread_chat_thread_id ON thread_chat(thread_id);
      CREATE INDEX IF NOT EXISTS idx_threads_updated_at ON threads(updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_missions_updated_at ON missions(updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_personal_tasks_due ON personal_tasks(status, due_at, reminded_at);
      CREATE INDEX IF NOT EXISTS idx_personal_tasks_source_ref ON personal_tasks(source_ref);
      CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(enabled, next_run_at);
      CREATE INDEX IF NOT EXISTS idx_goals_due ON goals(status, next_check_at);
      CREATE INDEX IF NOT EXISTS idx_memory_signals_proc ON memory_signals(processed, created_at);
      CREATE INDEX IF NOT EXISTS idx_automation_runs_at ON automation_runs(status, at);
    `);
  }

  private getTableColumns(table: string): Set<string> {
    return new Set(
      (
        this.db.query(`PRAGMA table_info(${table})`).all() as Array<{
          name: string;
        }>
      ).map((c) => c.name),
    );
  }

  private ensureIncrementalColumns(): void {
    if (!this.getTableColumns("notifications").has("interaction_json")) {
      this.db.exec("ALTER TABLE notifications ADD COLUMN interaction_json TEXT;");
    }
    const cfgCols = this.getTableColumns("bot_config");
    let addedThreadCols = false;
    if (!cfgCols.has("theme")) {
      this.db.exec(
        "ALTER TABLE bot_config ADD COLUMN theme TEXT NOT NULL DEFAULT 'dark';",
      );
    }
    if (!cfgCols.has("thread_use_main_model")) {
      this.db.exec(
        "ALTER TABLE bot_config ADD COLUMN thread_use_main_model INTEGER NOT NULL DEFAULT 1;",
      );
      addedThreadCols = true;
    }
    if (!cfgCols.has("thread_provider")) {
      this.db.exec(
        "ALTER TABLE bot_config ADD COLUMN thread_provider TEXT NOT NULL DEFAULT 'claude';",
      );
      addedThreadCols = true;
    }
    if (!cfgCols.has("thread_model")) {
      this.db.exec(
        "ALTER TABLE bot_config ADD COLUMN thread_model TEXT NOT NULL DEFAULT 'opus';",
      );
      addedThreadCols = true;
    }
    if (!cfgCols.has("thread_effort")) {
      this.db.exec(
        "ALTER TABLE bot_config ADD COLUMN thread_effort TEXT NOT NULL DEFAULT 'high';",
      );
      addedThreadCols = true;
    }
    if (!cfgCols.has("orchestrator_session_id")) {
      this.db.exec(
        "ALTER TABLE bot_config ADD COLUMN orchestrator_session_id TEXT;",
      );
    }
    if (!cfgCols.has("orchestrator_session_provider")) {
      this.db.exec(
        "ALTER TABLE bot_config ADD COLUMN orchestrator_session_provider TEXT;",
      );
    }
    if (!cfgCols.has("orchestrator_harness_version")) {
      this.db.exec(
        "ALTER TABLE bot_config ADD COLUMN orchestrator_harness_version TEXT;",
      );
    }
    if (!cfgCols.has("max_concurrent_threads")) {
      this.db.exec(
        "ALTER TABLE bot_config ADD COLUMN max_concurrent_threads INTEGER NOT NULL DEFAULT 3;",
      );
    }
    if (!cfgCols.has("daily_budget_usd")) {
      this.db.exec(
        "ALTER TABLE bot_config ADD COLUMN daily_budget_usd REAL NOT NULL DEFAULT 0;",
      );
    }

    if (addedThreadCols) {
      this.db
        .query(
          `UPDATE bot_config
           SET thread_provider = provider,
               thread_model = model,
               thread_effort = effort
           WHERE id = 1`,
        )
        .run();
    }

    const threadCols = this.getTableColumns("threads");
    if (!threadCols.has("goal_id")) {
      this.db.exec("ALTER TABLE threads ADD COLUMN goal_id TEXT;");
    }

    const msgCols = this.getTableColumns("orchestrator_messages");
    if (!msgCols.has("goal_id")) {
      this.db.exec("ALTER TABLE orchestrator_messages ADD COLUMN goal_id TEXT;");
    }
    if (!msgCols.has("surface")) {
      this.db.exec("ALTER TABLE orchestrator_messages ADD COLUMN surface TEXT;");
    }
    if (!msgCols.has("actions_json")) {
      this.db.exec(
        "ALTER TABLE orchestrator_messages ADD COLUMN actions_json TEXT;",
      );
    }
    if (!msgCols.has("mobile_card_json")) {
      this.db.exec(
        "ALTER TABLE orchestrator_messages ADD COLUMN mobile_card_json TEXT;",
      );
    }
    if (!msgCols.has("cards_json")) {
      this.db.exec(
        "ALTER TABLE orchestrator_messages ADD COLUMN cards_json TEXT;",
      );
    }

    const goalCols = this.getTableColumns("goals");
    if (!goalCols.has("domain")) {
      this.db.exec(
        "ALTER TABLE goals ADD COLUMN domain TEXT NOT NULL DEFAULT 'personal';",
      );
      this.db
        .query("UPDATE goals SET domain = 'dev' WHERE repo IS NOT NULL AND TRIM(repo) <> ''")
        .run();
    }

    const taskCols = this.getTableColumns("personal_tasks");
    if (!taskCols.has("reminded_at")) {
      this.db.exec("ALTER TABLE personal_tasks ADD COLUMN reminded_at TEXT;");
    }
  }

  private ensureDefaults(): void {
    const existing = this.db
      .query("SELECT id FROM bot_config WHERE id = 1")
      .get();
    if (!existing) {
      this.db
        .query(
          `INSERT INTO bot_config
           (id, name, finish, theme, paused, provider, model, effort,
            thread_use_main_model, thread_provider, thread_model, thread_effort,
            poll_interval_ms, max_concurrent_threads, daily_budget_usd,
            tailscale_enabled, remote_token)
           VALUES (1, ?, ?, 'dark', 0, ?, ?, ?, 1, ?, ?, ?, 120000, 3, 0, 0, ?)`,
        )
        .run(
          "Koda",
          "obsidiana",
          "claude",
          "opus",
          "high",
          "claude",
          "opus",
          "high",
          generateRemoteToken(),
        );
    } else {
      // Migrate legacy provider ('gemini' -> 'agy') and deprecated static model IDs
      this.db
        .query(
          `UPDATE bot_config
           SET provider = 'agy',
               model = CASE
                 WHEN model LIKE 'gemini-2.%' THEN 'gemini-4-neon'
                 ELSE model
               END
           WHERE provider = 'gemini'`,
        )
        .run();
      this.db
        .query(
          `UPDATE bot_config
           SET thread_provider = 'agy',
               thread_model = CASE
                 WHEN thread_model LIKE 'gemini-2.%' THEN 'gemini-4-neon'
                 ELSE thread_model
               END
           WHERE thread_provider = 'gemini'`,
        )
        .run();
      this.db
        .query(
          `UPDATE bot_config
           SET model = CASE model
             WHEN 'sonnet-4-6' THEN 'sonnet'
             WHEN 'claude-sonnet-4-6' THEN 'sonnet'
             WHEN 'opus-4-6' THEN 'opus'
             WHEN 'claude-opus-4-6' THEN 'opus'
             WHEN 'haiku-4-5' THEN 'haiku'
             WHEN 'claude-haiku-4-5' THEN 'haiku'
             WHEN 'gpt-5.4' THEN 'gpt-6.3-astra'
             WHEN 'gpt-5.3-codex' THEN 'gpt-6.3-astra'
             WHEN 'o3' THEN 'gpt-6.3-astra'
             ELSE model
           END,
           thread_model = CASE thread_model
             WHEN 'sonnet-4-6' THEN 'sonnet'
             WHEN 'claude-sonnet-4-6' THEN 'sonnet'
             WHEN 'opus-4-6' THEN 'opus'
             WHEN 'claude-opus-4-6' THEN 'opus'
             WHEN 'haiku-4-5' THEN 'haiku'
             WHEN 'claude-haiku-4-5' THEN 'haiku'
             WHEN 'gpt-5.4' THEN 'gpt-6.3-astra'
             WHEN 'gpt-5.3-codex' THEN 'gpt-6.3-astra'
             WHEN 'o3' THEN 'gpt-6.3-astra'
             ELSE thread_model
           END
           WHERE id = 1`,
        )
        .run();
    }

    this.db
      .query("UPDATE threads SET provider = 'agy' WHERE provider = 'gemini'")
      .run();

    // Remove the old hardcoded greeting message if it was seeded in an earlier version
    this.db
      .query(
        "DELETE FROM orchestrator_messages WHERE role = 'bot' AND text LIKE 'Hola. Soy **Koda**, tu orquestador local de repositorios.%'",
      )
      .run();

    this.ensureDefaultConnectors();
  }

  private ensureDefaultConnectors(): void {
    const defaultTransport: ConnectorTransport = "agy_plugin";

    const seeds: Array<{
      id: ConnectorId;
      name: string;
      description: string;
      transport: ConnectorTransport;
      syncIntervalMs: number;
      config: ConnectorConfig;
    }> = [
      {
        id: "gcalendar",
        name: "Google Calendar",
        description:
          "Agenda de hoy y próximos 7 días vía agy, alertas de reuniones próximas y conflictos horarios.",
        transport: defaultTransport,
        syncIntervalMs: 1_800_000,
        config: { lookaheadDays: 7 },
      },
      {
        id: "gmail",
        name: "Gmail",
        description:
          "Correos sin leer/importantes vía agy, detección de turnos/vencimientos y borradores seguros.",
        transport: defaultTransport,
        syncIntervalMs: 1_800_000,
        config: {
          gmailQuery: "is:unread newer_than:3d -category:promotions -category:social",
        },
      },
    ];

    for (const seed of seeds) {
      const exists = this.db
        .query("SELECT id FROM connectors WHERE id = ?")
        .get(seed.id);
      if (!exists) {
        this.db
          .query(
            `INSERT INTO connectors
             (id, name, description, enabled, transport, status, sync_interval_ms, last_sync_at, last_error, summary, config_json)
             VALUES (?, ?, ?, 1, ?, 'ok', ?, NULL, NULL, 'listo para sincronizar', ?)`,
          )
          .run(
            seed.id,
            seed.name,
            seed.description,
            seed.transport,
            seed.syncIntervalMs,
            JSON.stringify(seed.config),
          );
      }
    }

    // Migrate any legacy non-agy Google connectors to agy_plugin
    this.db
      .query(
        "UPDATE connectors SET transport = 'agy_plugin' WHERE id IN ('gcalendar', 'gmail') AND transport != 'agy_plugin'",
      )
      .run();
  }

  /**
   * Durable runtime recovery on daemon startup: marks any runs left mid-flight
   * from a prior crash/restart as interrupted so nothing stays stuck in "running".
   */
  recoverInterruptedRuns(): { recoveredThreads: number; recoveredTraces: number } {
    const runningThreads = this.db
      .query("SELECT id FROM threads WHERE status = 'running'")
      .all() as Array<{ id: string }>;

    const now = nowIso();
    for (const row of runningThreads) {
      this.db
        .query(
          "UPDATE thread_steps SET status = 'error', output = CASE WHEN output = '' THEN 'Interrumpido al reiniciar el daemon.' ELSE output END WHERE thread_id = ? AND status = 'running'",
        )
        .run(row.id);
      this.addThreadChat(row.id, {
        role: "assistant",
        text: "Esta ejecución se interrumpió al reiniciar el servidor. Envía un mensaje abajo para retomarla.",
      });
      this.db
        .query("UPDATE threads SET status = 'error', updated_at = ? WHERE id = ?")
        .run(now, row.id);
    }

    const traceRes = this.db
      .query(
        "UPDATE run_traces SET status = 'interrupted', error = COALESCE(error, 'Servidor reiniciado durante la ejecución'), finished_at = ? WHERE status = 'running'",
      )
      .run(now);

    return {
      recoveredThreads: runningThreads.length,
      recoveredTraces: Number(traceRes.changes ?? 0),
    };
  }

  // ==================== BOT CONFIG ====================

  getConfig(): BotConfig {
    if (this.configCache) {
      return { ...this.configCache };
    }
    const row = this.db
      .query("SELECT * FROM bot_config WHERE id = 1")
      .get() as Record<string, unknown>;

    const rawTheme = String(row.theme ?? "dark");
    const theme: ThemeMode =
      rawTheme === "light" || rawTheme === "dark" || rawTheme === "system"
        ? rawTheme
        : "dark";

    const cfg: BotConfig = {
      name: String(row.name),
      finish: String(row.finish) as SphereFinish,
      theme,
      paused: Boolean(row.paused),
      provider: String(row.provider) as ProviderId,
      model: String(row.model),
      effort: String(row.effort) as EffortLevel,
      threadUseMainModel:
        row.thread_use_main_model === undefined
          ? true
          : Boolean(row.thread_use_main_model),
      threadProvider: String(row.thread_provider ?? row.provider) as ProviderId,
      threadModel: String(row.thread_model ?? row.model),
      threadEffort: String(row.thread_effort ?? row.effort) as EffortLevel,
      pollIntervalMs: Number(row.poll_interval_ms),
      maxConcurrentThreads: Math.max(1, Number(row.max_concurrent_threads ?? 3)),
      dailyBudgetUsd: Math.max(0, Number(row.daily_budget_usd ?? 0)),
      tailscaleEnabled: Boolean(row.tailscale_enabled),
      remoteToken: String(row.remote_token),
    };
    this.configCache = cfg;
    return { ...cfg };
  }

  updateConfig(patch: Partial<BotConfig>): BotConfig {
    const cur = this.getConfig();
    const next: BotConfig = {
      ...cur,
      ...patch,
      name: (patch.name ?? cur.name).trim() || cur.name,
      maxConcurrentThreads: Math.max(
        1,
        Math.min(12, Math.round(patch.maxConcurrentThreads ?? cur.maxConcurrentThreads)),
      ),
      dailyBudgetUsd: Math.max(0, Number(patch.dailyBudgetUsd ?? cur.dailyBudgetUsd)),
    };

    this.db
      .query(
        `UPDATE bot_config
         SET name = ?, finish = ?, theme = ?, paused = ?, provider = ?, model = ?, effort = ?,
             thread_use_main_model = ?, thread_provider = ?, thread_model = ?, thread_effort = ?,
             poll_interval_ms = ?, max_concurrent_threads = ?, daily_budget_usd = ?,
             tailscale_enabled = ?, remote_token = ?
         WHERE id = 1`,
      )
      .run(
        next.name,
        next.finish,
        next.theme,
        next.paused ? 1 : 0,
        next.provider,
        next.model,
        next.effort,
        next.threadUseMainModel ? 1 : 0,
        next.threadProvider,
        next.threadModel,
        next.threadEffort,
        next.pollIntervalMs,
        next.maxConcurrentThreads,
        next.dailyBudgetUsd,
        next.tailscaleEnabled ? 1 : 0,
        next.remoteToken,
      );

    this.configCache = next;
    return { ...next };
  }

  getOrchestratorSession(): {
    sessionId: string | null;
    provider: ProviderId | null;
    harnessVersion: string | null;
  } {
    const row = this.db
      .query(
        "SELECT orchestrator_session_id, orchestrator_session_provider, orchestrator_harness_version FROM bot_config WHERE id = 1",
      )
      .get() as {
      orchestrator_session_id: string | null;
      orchestrator_session_provider: string | null;
      orchestrator_harness_version: string | null;
    } | null;

    return {
      sessionId: row?.orchestrator_session_id ?? null,
      provider:
        row?.orchestrator_session_provider &&
        isProviderId(row.orchestrator_session_provider)
          ? row.orchestrator_session_provider
          : null,
      harnessVersion: row?.orchestrator_harness_version ?? null,
    };
  }

  setOrchestratorSession(
    sessionId: string | null,
    provider: ProviderId | null,
    harnessVersion?: string | null,
  ): void {
    this.db
      .query(
        `UPDATE bot_config
         SET orchestrator_session_id = ?, orchestrator_session_provider = ?, orchestrator_harness_version = ?
         WHERE id = 1`,
      )
      .run(sessionId, provider, harnessVersion ?? null);
  }

  rotateRemoteToken(): BotConfig {
    return this.updateConfig({ remoteToken: generateRemoteToken() });
  }

  reconcileConfigWithCatalogs(catalogs: ModelCatalogMap): BotConfig | null {
    const cur = this.getConfig();

    const reconcileTriple = (
      rawProvider: ProviderId,
      rawModel: string,
      rawEffort: EffortLevel,
    ) => {
      const provider: ProviderId = isProviderId(rawProvider)
        ? rawProvider
        : "claude";
      const cat = catalogs[provider];
      if (!cat || cat.models.length === 0) {
        return { provider, model: rawModel, effort: rawEffort };
      }

      let model = rawModel;
      let opt = findModelOption(provider, model, catalogs);
      if (!opt) {
        model = cat.defaultModel;
        opt = findModelOption(provider, model, catalogs) ?? cat.models[0];
      } else if (opt.id !== model) {
        model = opt.id;
      }

      const effort =
        opt && opt.supportedEfforts.length > 0
          ? normalizeEffortForModel(rawEffort, opt)
          : rawEffort;

      return { provider, model, effort };
    };

    const main = reconcileTriple(cur.provider, cur.model, cur.effort);
    const thread = reconcileTriple(
      cur.threadProvider,
      cur.threadModel,
      cur.threadEffort,
    );

    if (
      main.provider === cur.provider &&
      main.model === cur.model &&
      main.effort === cur.effort &&
      thread.provider === cur.threadProvider &&
      thread.model === cur.threadModel &&
      thread.effort === cur.threadEffort
    ) {
      return null;
    }

    return this.updateConfig({
      provider: main.provider,
      model: main.model,
      effort: main.effort,
      threadProvider: thread.provider,
      threadModel: thread.model,
      threadEffort: thread.effort,
    });
  }

  // ==================== WATCHED TARGETS ====================

  listWatched(): WatchedTarget[] {
    const rows = this.db
      .query("SELECT * FROM watched_targets ORDER BY created_at DESC")
      .all() as Record<string, unknown>[];

    return rows.map((r) => ({
      id: String(r.id),
      repo: String(r.repo),
      prNumber: r.pr_number === null ? null : Number(r.pr_number),
      localPath: r.local_path === null ? null : String(r.local_path),
      status: String(r.status) as WatchHealth,
      note: String(r.note),
      lastSha: r.last_sha === null ? null : String(r.last_sha),
      lastCheckedAt: r.last_checked_at === null ? null : String(r.last_checked_at),
      etag: r.etag === null ? null : String(r.etag),
      createdAt: String(r.created_at),
    }));
  }

  getWatchedSnapshot(id: string): Record<string, unknown> | null {
    const row = this.db
      .query("SELECT snapshot_json FROM watched_targets WHERE id = ?")
      .get(id) as { snapshot_json: string | null } | null;
    if (!row?.snapshot_json) return null;
    try {
      return JSON.parse(row.snapshot_json) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  findWatched(repo: string, prNumber: number | null = null): WatchedTarget | null {
    const lower = repo.trim().toLowerCase();
    const row = (
      prNumber === null
        ? this.db
            .query(
              "SELECT * FROM watched_targets WHERE lower(repo) = ? AND pr_number IS NULL LIMIT 1",
            )
            .get(lower)
        : this.db
            .query(
              "SELECT * FROM watched_targets WHERE lower(repo) = ? AND pr_number = ? LIMIT 1",
            )
            .get(lower, prNumber)
    ) as Record<string, unknown> | null;
    if (!row) return null;
    return {
      id: String(row.id),
      repo: String(row.repo),
      prNumber: row.pr_number === null ? null : Number(row.pr_number),
      localPath: row.local_path === null ? null : String(row.local_path),
      status: String(row.status) as WatchHealth,
      note: String(row.note),
      lastSha: row.last_sha === null ? null : String(row.last_sha),
      lastCheckedAt: row.last_checked_at === null ? null : String(row.last_checked_at),
      etag: row.etag === null ? null : String(row.etag),
      createdAt: String(row.created_at),
    };
  }

  addWatched(input: {
    repo: string;
    prNumber?: number | null;
    localPath?: string | null;
  }): WatchedTarget {
    const existing = this.findWatched(input.repo, input.prNumber ?? null);
    if (existing) return existing;

    const id = `wt_${randomUUID().slice(0, 8)}`;
    const createdAt = nowIso();
    this.db
      .query(
        `INSERT INTO watched_targets
         (id, repo, pr_number, local_path, status, note, created_at)
         VALUES (?, ?, ?, ?, 'unknown', 'observando', ?)`,
      )
      .run(
        id,
        input.repo.trim(),
        input.prNumber ?? null,
        input.localPath?.trim() || null,
        createdAt,
      );
    return this.listWatched().find((w) => w.id === id)!;
  }

  updateWatchedState(
    id: string,
    patch: {
      status?: WatchHealth;
      note?: string;
      lastSha?: string | null;
      etag?: string | null;
      snapshot?: Record<string, unknown> | null;
      lastCheckedAt?: string;
    },
  ): void {
    const cur = this.db
      .query("SELECT * FROM watched_targets WHERE id = ?")
      .get(id) as {
      status: string;
      note: string;
      last_sha: string | null;
      etag: string | null;
      snapshot_json: string | null;
    } | null;
    if (!cur) return;

    this.db
      .query(
        `UPDATE watched_targets
         SET status = ?, note = ?, last_sha = ?, etag = ?, snapshot_json = ?, last_checked_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.status ?? cur.status,
        patch.note ?? cur.note,
        patch.lastSha !== undefined ? patch.lastSha : cur.last_sha,
        patch.etag !== undefined ? patch.etag : cur.etag,
        patch.snapshot !== undefined
          ? patch.snapshot === null
            ? null
            : JSON.stringify(patch.snapshot)
          : cur.snapshot_json,
        patch.lastCheckedAt ?? nowIso(),
        id,
      );
  }

  removeWatched(id: string): boolean {
    const res = this.db
      .query("DELETE FROM watched_targets WHERE id = ?")
      .run(id);
    return res.changes > 0;
  }

  // ==================== ORCHESTRATOR MESSAGES ====================

  listOrchestratorMessages(limit = 120): OrchestratorMessage[] {
    const rows = this.db
      .query(
        `SELECT * FROM orchestrator_messages ORDER BY rowid DESC LIMIT ?`,
      )
      .all(limit) as Record<string, unknown>[];

    return rows.reverse().map((r) => this.mapMessage(r));
  }

  getMessage(id: string): OrchestratorMessage | null {
    const row = this.db.query("SELECT * FROM orchestrator_messages WHERE id = ?")
      .get(id) as Record<string, unknown> | null;
    return row ? this.mapMessage(row) : null;
  }

  private mapMessage(r: Record<string, unknown>): OrchestratorMessage {
    return {
      id: String(r.id),
      role: String(r.role) as "user" | "bot",
      text: String(r.text),
      followUpText: r.follow_up_text ? String(r.follow_up_text) : undefined,
      threadId: r.thread_id ? String(r.thread_id) : undefined,
      goalId: r.goal_id ? String(r.goal_id) : undefined,
      surface: r.surface ? (String(r.surface) as SurfaceId) : undefined,
      decisionCard: r.decision_card_json
        ? (JSON.parse(String(r.decision_card_json)) as DecisionCard)
        : undefined,
      actions: r.actions_json
        ? (JSON.parse(String(r.actions_json)) as OrchestratorActionResult[])
        : undefined,
      mobileCard: r.mobile_card_json
        ? (JSON.parse(String(r.mobile_card_json)) as MobileInstallCard)
        : undefined,
      cards: r.cards_json
        ? (JSON.parse(String(r.cards_json)) as UiCard[])
        : undefined,
      createdAt: String(r.created_at),
    };
  }

  addOrchestratorMessage(input: {
    role: "user" | "bot";
    text: string;
    followUpText?: string;
    threadId?: string;
    goalId?: string;
    surface?: SurfaceId;
    decisionCard?: DecisionCard;
    actions?: OrchestratorActionResult[];
    mobileCard?: MobileInstallCard;
    cards?: UiCard[];
  }): OrchestratorMessage {
    const id = `om_${randomUUID().slice(0, 8)}`;
    const createdAt = nowIso();
    this.db
      .query(
        `INSERT INTO orchestrator_messages
         (id, role, text, follow_up_text, thread_id, goal_id, surface, decision_card_json, actions_json, mobile_card_json, cards_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.role,
        input.text,
        input.followUpText ?? null,
        input.threadId ?? null,
        input.goalId ?? null,
        input.surface ?? null,
        input.decisionCard ? JSON.stringify(input.decisionCard) : null,
        input.actions && input.actions.length > 0
          ? JSON.stringify(input.actions)
          : null,
        input.mobileCard ? JSON.stringify(input.mobileCard) : null,
        input.cards && input.cards.length > 0
          ? JSON.stringify(input.cards)
          : null,
        createdAt,
      );

    return {
      id,
      role: input.role,
      text: input.text,
      followUpText: input.followUpText,
      threadId: input.threadId,
      goalId: input.goalId,
      surface: input.surface,
      decisionCard: input.decisionCard,
      actions: input.actions && input.actions.length > 0 ? input.actions : undefined,
      mobileCard: input.mobileCard,
      cards: input.cards && input.cards.length > 0 ? input.cards : undefined,
      createdAt,
    };
  }

  markDecisionChosen(messageId: string): OrchestratorMessage | null {
    return this.markDecisionResolved(messageId, { chosen: true });
  }

  markDecisionResolved(
    messageId: string,
    state: {
      chosen?: boolean;
      rejected?: boolean;
      executing?: boolean;
      resultStatus?: "ok" | "error";
      resultSummary?: string;
      resultUrl?: string;
    },
  ): OrchestratorMessage | null {
    const msg = this.getMessage(messageId);
    if (!msg?.decisionCard) return null;
    const updatedCard: DecisionCard = {
      ...msg.decisionCard,
      chosen: state.chosen ?? msg.decisionCard.chosen,
      rejected: state.rejected ?? msg.decisionCard.rejected,
      executing:
        state.executing !== undefined
          ? state.executing
          : msg.decisionCard.executing,
      resultStatus: state.resultStatus ?? msg.decisionCard.resultStatus,
      resultSummary: state.resultSummary ?? msg.decisionCard.resultSummary,
      resultUrl: state.resultUrl ?? msg.decisionCard.resultUrl,
    };
    this.db
      .query(
        "UPDATE orchestrator_messages SET decision_card_json = ? WHERE id = ?",
      )
      .run(JSON.stringify(updatedCard), messageId);
    return { ...msg, decisionCard: updatedCard };
  }

  // ==================== THREADS ====================

  private mapThreadStep(s: Record<string, unknown>): ThreadStep {
    return {
      id: String(s.id),
      threadId: String(s.thread_id),
      tool: String(s.tool),
      arg: String(s.arg),
      output: String(s.output),
      diffAdd: s.diff_add === null ? undefined : Number(s.diff_add),
      diffDel: s.diff_del === null ? undefined : Number(s.diff_del),
      status: String(s.status) as "running" | "done" | "error",
      createdAt: String(s.created_at),
    };
  }

  private mapThreadChat(c: Record<string, unknown>): ThreadChatEntry {
    return {
      id: String(c.id),
      threadId: String(c.thread_id),
      role: String(c.role) as "user" | "assistant" | "step",
      text: String(c.text),
      stepId: c.step_id ? String(c.step_id) : undefined,
      createdAt: String(c.created_at),
    };
  }

  private mapThreadRow(
    r: Record<string, unknown>,
    steps: ThreadStep[],
    chat: ThreadChatEntry[],
  ): AgentThread {
    return {
      id: String(r.id),
      sessionId: r.session_id ? String(r.session_id) : null,
      goalId: r.goal_id ? String(r.goal_id) : null,
      title: String(r.title),
      repo: r.repo ? String(r.repo) : null,
      prNumber: r.pr_number === null ? null : Number(r.pr_number),
      provider: String(r.provider) as ProviderId,
      model: String(r.model),
      effort: String(r.effort) as EffortLevel,
      branch: String(r.branch),
      worktreePath: r.worktree_path ? String(r.worktree_path) : null,
      status: String(r.status) as ThreadStatus,
      pendingCmd: r.pending_cmd ? String(r.pending_cmd) : null,
      durationMs: Number(r.duration_ms),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      steps,
      chat,
    };
  }

  listThreads(limit?: number): AgentThread[] {
    const rows = (
      limit !== undefined
        ? this.db
            .query("SELECT * FROM threads ORDER BY updated_at DESC LIMIT ?")
            .all(limit)
        : this.db.query("SELECT * FROM threads ORDER BY updated_at DESC").all()
    ) as Record<string, unknown>[];

    if (rows.length === 0) return [];

    let stepRows: Record<string, unknown>[];
    let chatRows: Record<string, unknown>[];

    if (limit !== undefined) {
      const ids = rows.map((r) => String(r.id));
      const placeholders = ids.map(() => "?").join(",");
      stepRows = this.db
        .query(
          `SELECT * FROM thread_steps WHERE thread_id IN (${placeholders}) ORDER BY rowid ASC`,
        )
        .all(...ids) as Record<string, unknown>[];
      chatRows = this.db
        .query(
          `SELECT * FROM thread_chat WHERE thread_id IN (${placeholders}) ORDER BY rowid ASC`,
        )
        .all(...ids) as Record<string, unknown>[];
    } else {
      stepRows = this.db
        .query("SELECT * FROM thread_steps ORDER BY rowid ASC")
        .all() as Record<string, unknown>[];
      chatRows = this.db
        .query("SELECT * FROM thread_chat ORDER BY rowid ASC")
        .all() as Record<string, unknown>[];
    }

    const stepsByThread = new Map<string, ThreadStep[]>();
    for (const s of stepRows) {
      const tid = String(s.thread_id);
      let list = stepsByThread.get(tid);
      if (!list) {
        list = [];
        stepsByThread.set(tid, list);
      }
      list.push(this.mapThreadStep(s));
    }

    const chatByThread = new Map<string, ThreadChatEntry[]>();
    for (const c of chatRows) {
      const tid = String(c.thread_id);
      let list = chatByThread.get(tid);
      if (!list) {
        list = [];
        chatByThread.set(tid, list);
      }
      list.push(this.mapThreadChat(c));
    }

    return rows.map((r) => {
      const id = String(r.id);
      return this.mapThreadRow(
        r,
        stepsByThread.get(id) ?? [],
        chatByThread.get(id) ?? [],
      );
    });
  }

  getThread(id: string): AgentThread | null {
    const row = this.db
      .query("SELECT * FROM threads WHERE id = ?")
      .get(id) as Record<string, unknown> | null;
    return row ? this.hydrateThread(row) : null;
  }

  private hydrateThread(r: Record<string, unknown>): AgentThread {
    const id = String(r.id);
    const stepRows = this.db
      .query("SELECT * FROM thread_steps WHERE thread_id = ? ORDER BY rowid ASC")
      .all(id) as Record<string, unknown>[];
    const chatRows = this.db
      .query("SELECT * FROM thread_chat WHERE thread_id = ? ORDER BY rowid ASC")
      .all(id) as Record<string, unknown>[];

    return this.mapThreadRow(
      r,
      stepRows.map((s) => this.mapThreadStep(s)),
      chatRows.map((c) => this.mapThreadChat(c)),
    );
  }

  createThread(input: {
    title: string;
    goalId?: string | null;
    repo?: string | null;
    prNumber?: number | null;
    provider: ProviderId;
    model: string;
    effort: EffortLevel;
    branch?: string;
    worktreePath?: string | null;
    status?: ThreadStatus;
    pendingCmd?: string | null;
  }): AgentThread {
    const id = `th_${randomUUID().slice(0, 8)}`;
    const now = nowIso();
    this.db
      .query(
        `INSERT INTO threads
         (id, session_id, goal_id, title, repo, pr_number, provider, model, effort, branch, worktree_path, status, pending_cmd, duration_ms, created_at, updated_at)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        id,
        input.goalId ?? null,
        input.title,
        input.repo ?? null,
        input.prNumber ?? null,
        input.provider,
        input.model,
        input.effort,
        input.branch ?? "local",
        input.worktreePath ?? null,
        input.status ?? "running",
        input.pendingCmd ?? null,
        now,
        now,
      );
    return this.getThread(id)!;
  }

  updateThread(
    id: string,
    patch: Partial<{
      sessionId: string | null;
      goalId: string | null;
      title: string;
      provider: ProviderId;
      model: string;
      effort: EffortLevel;
      branch: string;
      worktreePath: string | null;
      status: ThreadStatus;
      pendingCmd: string | null;
      durationMs: number;
    }>,
  ): AgentThread | null {
    const cur = this.getThread(id);
    if (!cur) return null;

    this.db
      .query(
        `UPDATE threads
         SET session_id = ?, goal_id = ?, title = ?, provider = ?, model = ?, effort = ?,
             branch = ?, worktree_path = ?, status = ?, pending_cmd = ?,
             duration_ms = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.sessionId !== undefined ? patch.sessionId : cur.sessionId,
        patch.goalId !== undefined ? patch.goalId : cur.goalId,
        patch.title ?? cur.title,
        patch.provider ?? cur.provider,
        patch.model ?? cur.model,
        patch.effort ?? cur.effort,
        patch.branch ?? cur.branch,
        patch.worktreePath !== undefined ? patch.worktreePath : cur.worktreePath,
        patch.status ?? cur.status,
        patch.pendingCmd !== undefined ? patch.pendingCmd : cur.pendingCmd,
        patch.durationMs ?? cur.durationMs,
        nowIso(),
        id,
      );

    return this.getThread(id);
  }

  addThreadStep(
    threadId: string,
    input: {
      tool: string;
      arg: string;
      output?: string;
      diffAdd?: number;
      diffDel?: number;
      status?: "running" | "done" | "error";
    },
  ): ThreadStep {
    const id = `st_${randomUUID().slice(0, 8)}`;
    const now = nowIso();
    this.db
      .query(
        `INSERT INTO thread_steps
         (id, thread_id, tool, arg, output, diff_add, diff_del, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        threadId,
        input.tool,
        input.arg,
        input.output ?? "",
        input.diffAdd ?? null,
        input.diffDel ?? null,
        input.status ?? "running",
        now,
      );

    this.addThreadChat(threadId, { role: "step", text: "", stepId: id });
    this.touchThread(threadId);

    return {
      id,
      threadId,
      tool: input.tool,
      arg: input.arg,
      output: input.output ?? "",
      diffAdd: input.diffAdd,
      diffDel: input.diffDel,
      status: input.status ?? "running",
      createdAt: now,
    };
  }

  updateThreadStep(
    stepId: string,
    patch: { output?: string; status?: "running" | "done" | "error" },
  ): void {
    const cur = this.db
      .query("SELECT * FROM thread_steps WHERE id = ?")
      .get(stepId) as {
      thread_id: string;
      output: string;
      status: string;
    } | null;
    if (!cur) return;

    this.db
      .query("UPDATE thread_steps SET output = ?, status = ? WHERE id = ?")
      .run(
        patch.output !== undefined ? patch.output : cur.output,
        patch.status ?? cur.status,
        stepId,
      );
    this.touchThread(cur.thread_id);
  }

  markRunningStepsError(threadId: string, reason: string): void {
    this.db
      .query(
        "UPDATE thread_steps SET status = 'error', output = CASE WHEN output = '' THEN ? ELSE output END WHERE thread_id = ? AND status = 'running'",
      )
      .run(reason, threadId);
    this.touchThread(threadId);
  }

  addThreadChat(
    threadId: string,
    input: { role: "user" | "assistant" | "step"; text: string; stepId?: string },
  ): ThreadChatEntry {
    const id = `tc_${randomUUID().slice(0, 8)}`;
    const now = nowIso();
    this.db
      .query(
        `INSERT INTO thread_chat (id, thread_id, role, text, step_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, threadId, input.role, input.text, input.stepId ?? null, now);
    this.touchThread(threadId);
    return {
      id,
      threadId,
      role: input.role,
      text: input.text,
      stepId: input.stepId,
      createdAt: now,
    };
  }

  private touchThread(id: string): void {
    this.db
      .query("UPDATE threads SET updated_at = ? WHERE id = ?")
      .run(nowIso(), id);
  }

  // ==================== GOALS ====================

  private mapGoal(r: Record<string, unknown>): AgentGoal {
    const rawDomain = String(r.domain ?? "");
    const repo = r.repo ? String(r.repo) : null;
    const domain: LifeDomain = isLifeDomain(rawDomain)
      ? rawDomain
      : repo
        ? "dev"
        : "personal";
    return {
      id: String(r.id),
      title: String(r.title),
      description: String(r.description ?? ""),
      successCriteria: String(r.success_criteria ?? ""),
      domain,
      repo,
      status: String(r.status) as GoalStatus,
      progressNote: String(r.progress_note ?? ""),
      cadenceMinutes: Number(r.cadence_minutes ?? 0),
      lastCheckedAt: r.last_checked_at ? String(r.last_checked_at) : null,
      nextCheckAt: r.next_check_at ? String(r.next_check_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listGoals(): AgentGoal[] {
    const rows = this.db
      .query(
        `SELECT * FROM goals
         ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END,
                  updated_at DESC`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapGoal(r));
  }

  getGoal(id: string): AgentGoal | null {
    const row = this.db
      .query("SELECT * FROM goals WHERE id = ?")
      .get(id) as Record<string, unknown> | null;
    return row ? this.mapGoal(row) : null;
  }

  createGoal(input: {
    title: string;
    description?: string;
    successCriteria?: string;
    domain?: LifeDomain;
    repo?: string | null;
    cadenceMinutes?: number;
  }): AgentGoal {
    const id = `gl_${randomUUID().slice(0, 8)}`;
    const now = nowIso();
    const cadence = Math.max(0, Math.round(input.cadenceMinutes ?? 1440));
    const nextCheckAt =
      cadence > 0
        ? new Date(Date.now() + cadence * 60_000).toISOString()
        : null;
    const repo = input.repo?.trim() || null;
    const domain: LifeDomain =
      input.domain && isLifeDomain(input.domain)
        ? input.domain
        : repo
          ? "dev"
          : "personal";

    this.db
      .query(
        `INSERT INTO goals
         (id, title, description, success_criteria, domain, repo, status, progress_note, cadence_minutes, last_checked_at, next_check_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', '', ?, NULL, ?, ?, ?)`,
      )
      .run(
        id,
        input.title.trim(),
        input.description?.trim() ?? "",
        input.successCriteria?.trim() ?? "",
        domain,
        repo,
        cadence,
        nextCheckAt,
        now,
        now,
      );
    return this.getGoal(id)!;
  }

  updateGoal(
    id: string,
    patch: Partial<{
      title: string;
      description: string;
      successCriteria: string;
      domain: LifeDomain;
      repo: string | null;
      status: GoalStatus;
      progressNote: string;
      cadenceMinutes: number;
      lastCheckedAt: string | null;
      nextCheckAt: string | null;
    }>,
  ): AgentGoal | null {
    const cur = this.getGoal(id);
    if (!cur) return null;

    const cadence =
      patch.cadenceMinutes !== undefined
        ? Math.max(0, Math.round(patch.cadenceMinutes))
        : cur.cadenceMinutes;
    const status = patch.status ?? cur.status;
    let nextCheckAt =
      patch.nextCheckAt !== undefined ? patch.nextCheckAt : cur.nextCheckAt;

    if (patch.cadenceMinutes !== undefined && patch.nextCheckAt === undefined) {
      nextCheckAt =
        cadence > 0 && status === "active"
          ? new Date(Date.now() + cadence * 60_000).toISOString()
          : null;
    } else if (status !== "active" && patch.nextCheckAt === undefined) {
      nextCheckAt = null;
    }

    const domain: LifeDomain =
      patch.domain && isLifeDomain(patch.domain) ? patch.domain : cur.domain;

    this.db
      .query(
        `UPDATE goals
         SET title = ?, description = ?, success_criteria = ?, domain = ?, repo = ?, status = ?,
             progress_note = ?, cadence_minutes = ?, last_checked_at = ?, next_check_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title?.trim() || cur.title,
        patch.description !== undefined ? patch.description : cur.description,
        patch.successCriteria !== undefined
          ? patch.successCriteria
          : cur.successCriteria,
        domain,
        patch.repo !== undefined ? patch.repo : cur.repo,
        status,
        patch.progressNote !== undefined ? patch.progressNote : cur.progressNote,
        cadence,
        patch.lastCheckedAt !== undefined
          ? patch.lastCheckedAt
          : cur.lastCheckedAt,
        nextCheckAt,
        nowIso(),
        id,
      );

    return this.getGoal(id);
  }

  deleteGoal(id: string): boolean {
    const res = this.db.query("DELETE FROM goals WHERE id = ?").run(id);
    return res.changes > 0;
  }

  listDueGoals(now = nowIso()): AgentGoal[] {
    const rows = this.db
      .query(
        `SELECT * FROM goals
         WHERE status = 'active' AND next_check_at IS NOT NULL AND next_check_at <= ?
         ORDER BY next_check_at ASC`,
      )
      .all(now) as Record<string, unknown>[];
    return rows.map((r) => this.mapGoal(r));
  }

  // ==================== PERSONAL INBOX TASKS ====================

  private mapTask(r: Record<string, unknown>): PersonalTask {
    const rawDomain = String(r.domain ?? "personal");
    const rawPriority = String(r.priority ?? "normal");
    const rawStatus = String(r.status ?? "open");
    const rawSource = String(r.source ?? "user");
    return {
      id: String(r.id),
      title: String(r.title),
      notes: String(r.notes ?? ""),
      domain: isLifeDomain(rawDomain) ? rawDomain : "personal",
      priority: isTaskPriority(rawPriority) ? rawPriority : "normal",
      status: isTaskStatus(rawStatus) ? rawStatus : "open",
      dueAt: r.due_at ? String(r.due_at) : null,
      source: isTaskSource(rawSource) ? rawSource : "user",
      sourceRef: r.source_ref ? String(r.source_ref) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      completedAt: r.completed_at ? String(r.completed_at) : null,
    };
  }

  listTasks(): PersonalTask[] {
    const rows = this.db
      .query(
        `SELECT * FROM personal_tasks
         ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'snoozed' THEN 1 ELSE 2 END,
                  CASE WHEN due_at IS NULL THEN 1 ELSE 0 END,
                  due_at ASC,
                  CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
                  created_at DESC`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapTask(r));
  }

  getTask(id: string): PersonalTask | null {
    const row = this.db
      .query("SELECT * FROM personal_tasks WHERE id = ?")
      .get(id) as Record<string, unknown> | null;
    return row ? this.mapTask(row) : null;
  }

  findTaskBySourceRef(sourceRef: string): PersonalTask | null {
    const row = this.db
      .query("SELECT * FROM personal_tasks WHERE source_ref = ? LIMIT 1")
      .get(sourceRef) as Record<string, unknown> | null;
    return row ? this.mapTask(row) : null;
  }

  createTask(input: {
    title: string;
    notes?: string;
    domain?: LifeDomain;
    priority?: TaskPriority;
    dueAt?: string | null;
    source?: TaskSource;
    sourceRef?: string | null;
  }): PersonalTask {
    const id = `tk_${randomUUID().slice(0, 8)}`;
    const now = nowIso();
    const domain: LifeDomain =
      input.domain && isLifeDomain(input.domain) ? input.domain : "personal";
    const priority: TaskPriority =
      input.priority && isTaskPriority(input.priority)
        ? input.priority
        : this.preferences.priority(domain);
    const source: TaskSource =
      input.source && isTaskSource(input.source) ? input.source : "user";

    this.db
      .query(
        `INSERT INTO personal_tasks
         (id, title, notes, domain, priority, status, due_at, source, source_ref, created_at, updated_at, completed_at)
         VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        id,
        input.title.trim(),
        input.notes?.trim() ?? "",
        domain,
        priority,
        input.dueAt ?? null,
        source,
        input.sourceRef ?? null,
        now,
        now,
      );
    return this.getTask(id)!;
  }

  updateTask(
    id: string,
    patch: Partial<{
      title: string;
      notes: string;
      domain: LifeDomain;
      priority: TaskPriority;
      status: TaskStatus;
      dueAt: string | null;
    }>,
  ): PersonalTask | null {
    const cur = this.getTask(id);
    if (!cur) return null;

    const status: TaskStatus =
      patch.status && isTaskStatus(patch.status) ? patch.status : cur.status;
    const completedAt =
      status === "done"
        ? cur.completedAt ?? nowIso()
        : patch.status !== undefined
          ? null
          : cur.completedAt;

    const nextDue = patch.dueAt !== undefined ? patch.dueAt : cur.dueAt;
    const resetReminder = (patch.dueAt !== undefined && patch.dueAt !== cur.dueAt) ||
      (status === "open" && cur.status !== "open");

    if (resetReminder) {
      this.db
        .query(
          `UPDATE personal_tasks
           SET title = ?, notes = ?, domain = ?, priority = ?, status = ?, due_at = ?, reminded_at = NULL, updated_at = ?, completed_at = ?
           WHERE id = ?`,
        )
        .run(
          patch.title?.trim() || cur.title,
          patch.notes !== undefined ? patch.notes : cur.notes,
          patch.domain && isLifeDomain(patch.domain) ? patch.domain : cur.domain,
          patch.priority && isTaskPriority(patch.priority)
            ? patch.priority
            : cur.priority,
          status,
          nextDue,
          nowIso(),
          completedAt,
          id,
        );
    } else {
      this.db
        .query(
          `UPDATE personal_tasks
           SET title = ?, notes = ?, domain = ?, priority = ?, status = ?, due_at = ?, updated_at = ?, completed_at = ?
           WHERE id = ?`,
        )
        .run(
          patch.title?.trim() || cur.title,
          patch.notes !== undefined ? patch.notes : cur.notes,
          patch.domain && isLifeDomain(patch.domain) ? patch.domain : cur.domain,
          patch.priority && isTaskPriority(patch.priority)
            ? patch.priority
            : cur.priority,
          status,
          nextDue,
          nowIso(),
          completedAt,
          id,
        );
    }

    return this.getTask(id);
  }

  deleteTask(id: string): boolean {
    const res = this.db
      .query("DELETE FROM personal_tasks WHERE id = ?")
      .run(id);
    return res.changes > 0;
  }

  listDueTasksToRemind(now = nowIso()): PersonalTask[] {
    const rows = this.db
      .query(
        `SELECT * FROM personal_tasks
         WHERE status = 'open'
           AND due_at IS NOT NULL
           AND due_at <= ?
           AND reminded_at IS NULL
         ORDER BY due_at ASC`,
      )
      .all(now) as Record<string, unknown>[];
    return rows.map((r) => this.mapTask(r));
  }

  markTaskReminded(id: string, remindedAt = nowIso()): void {
    this.db
      .query("UPDATE personal_tasks SET reminded_at = ? WHERE id = ?")
      .run(remindedAt, id);
  }

  // ==================== PERSISTED NOTIFICATIONS ====================

  recordNotification(input: {
    interaction?: AlertInteraction;
    title: string;
    body: string;
    kind?: NotificationKind;
    threadId?: string;
  }): AgentNotification {
    const createdAt = nowIso();
    const kind: NotificationKind = input.kind ?? "system";
    const info = this.db
      .query(
        `INSERT INTO notifications (title, body, kind, thread_id, created_at, interaction_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.title.trim(),
        input.body.trim(),
        kind,
        input.threadId ?? null,
        createdAt,
        input.interaction ? JSON.stringify(input.interaction) : null,
      );
    const id = Number(info.lastInsertRowid);

    // Keep the table bounded to the latest 250 notifications
    if (id > 250) {
      this.db.query("DELETE FROM notifications WHERE id <= ?").run(id - 250);
    }

    return {
      id,
      title: input.title.trim(),
      body: input.body.trim(),
      kind,
      threadId: input.threadId,
      interaction: input.interaction,
      createdAt,
    };
  }

  getLatestNotificationId(): number {
    const row = this.db
      .query("SELECT COALESCE(MAX(id), 0) as max_id FROM notifications")
      .get() as { max_id: number } | null;
    return Number(row?.max_id ?? 0);
  }

  listNotificationsSince(
    sinceId: number,
    limit = 40,
  ): { latestId: number; notifications: AgentNotification[] } {
    const safeSince = Math.max(0, Math.floor(sinceId));
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .query(
        `SELECT * FROM notifications
         WHERE id > ?
         ORDER BY id ASC
         LIMIT ?`,
      )
      .all(safeSince, safeLimit) as Record<string, unknown>[];

    return {
      latestId: this.getLatestNotificationId(),
      notifications: rows.map((r) => this.mapNotification(r)),
    };
  }

  getNotification(id: number): AgentNotification | null {
    const row = this.db.query("SELECT * FROM notifications WHERE id = ?")
      .get(id) as Record<string, unknown> | null;
    return row ? this.mapNotification(row) : null;
  }

  updateInteraction(id: number, interaction: AlertInteraction): void {
    this.db.query("UPDATE notifications SET interaction_json = ? WHERE id = ?")
      .run(JSON.stringify(interaction), id);
  }

  private mapNotification(r: Record<string, unknown>): AgentNotification {
    return {
      id: Number(r.id),
      title: String(r.title),
      body: String(r.body),
      kind: String(r.kind ?? "system") as NotificationKind,
      interaction: r.interaction_json ? JSON.parse(String(r.interaction_json)) : undefined,
      threadId: r.thread_id ? String(r.thread_id) : undefined,
      createdAt: String(r.created_at),
    };
  }

  // ==================== CONNECTORS ====================

  private mapConnector(r: Record<string, unknown>): ConnectorState {
    let config: ConnectorConfig = {};
    try {
      config = JSON.parse(String(r.config_json ?? "{}")) as ConnectorConfig;
    } catch {
      config = {};
    }
    const id = String(r.id);
    const transport = String(r.transport ?? "agy_plugin");
    return {
      id: isConnectorId(id) ? id : "gcalendar",
      name: String(r.name),
      description: String(r.description ?? ""),
      enabled: Boolean(r.enabled),
      transport: isConnectorTransport(transport) ? transport : "agy_plugin",
      status: String(r.status ?? "disabled") as ConnectorHealth,
      syncIntervalMs: Math.max(60_000, Number(r.sync_interval_ms ?? 1_800_000)),
      lastSyncAt: r.last_sync_at ? String(r.last_sync_at) : null,
      lastError: r.last_error ? String(r.last_error) : null,
      summary: String(r.summary ?? ""),
      config,
    };
  }

  listConnectors(): ConnectorState[] {
    const rows = this.db
      .query("SELECT * FROM connectors ORDER BY id ASC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapConnector(r));
  }

  getConnector(id: ConnectorId): ConnectorState | null {
    const row = this.db
      .query("SELECT * FROM connectors WHERE id = ?")
      .get(id) as Record<string, unknown> | null;
    return row ? this.mapConnector(row) : null;
  }

  updateConnector(
    id: ConnectorId,
    patch: Partial<{
      enabled: boolean;
      transport: ConnectorTransport;
      status: ConnectorHealth;
      syncIntervalMs: number;
      lastSyncAt: string | null;
      lastError: string | null;
      summary: string;
      config: Partial<ConnectorConfig>;
    }>,
  ): ConnectorState | null {
    const cur = this.getConnector(id);
    if (!cur) return null;

    const enabled = patch.enabled !== undefined ? patch.enabled : cur.enabled;
    const transport: ConnectorTransport =
      patch.transport && isConnectorTransport(patch.transport)
        ? patch.transport
        : cur.transport;
    const status: ConnectorHealth =
      patch.status !== undefined
        ? patch.status
        : !enabled
          ? "disabled"
          : cur.status === "disabled"
            ? "ok"
            : cur.status;
    const syncIntervalMs =
      patch.syncIntervalMs !== undefined
        ? Math.max(60_000, Math.round(patch.syncIntervalMs))
        : cur.syncIntervalMs;
    const nextConfig: ConnectorConfig = patch.config
      ? { ...cur.config, ...patch.config }
      : cur.config;

    this.db
      .query(
        `UPDATE connectors
         SET enabled = ?, transport = ?, status = ?, sync_interval_ms = ?,
             last_sync_at = ?, last_error = ?, summary = ?, config_json = ?
         WHERE id = ?`,
      )
      .run(
        enabled ? 1 : 0,
        transport,
        status,
        syncIntervalMs,
        patch.lastSyncAt !== undefined ? patch.lastSyncAt : cur.lastSyncAt,
        patch.lastError !== undefined ? patch.lastError : cur.lastError,
        patch.summary !== undefined ? patch.summary : cur.summary,
        JSON.stringify(nextConfig),
        id,
      );
    return this.getConnector(id);
  }

  // ==================== MCP BRIDGE SERVERS ====================

  private mapMcpServer(r: Record<string, unknown>): McpServerState {
    let args: string[] = [];
    let headers: Record<string, string> = {};
    let tools: McpToolInfo[] = [];
    try {
      const parsedArgs = JSON.parse(String(r.args_json ?? "[]")) as unknown;
      if (Array.isArray(parsedArgs)) args = parsedArgs.map(String);
    } catch {
      args = [];
    }
    try {
      const parsedHeaders = JSON.parse(String(r.headers_json ?? "{}")) as unknown;
      if (parsedHeaders && typeof parsedHeaders === "object") {
        headers = parsedHeaders as Record<string, string>;
      }
    } catch {
      headers = {};
    }
    try {
      const parsedTools = JSON.parse(String(r.tools_json ?? "[]")) as unknown;
      if (Array.isArray(parsedTools)) tools = parsedTools as McpToolInfo[];
    } catch {
      tools = [];
    }

    const rawTransport = String(r.transport ?? "http");
    return {
      id: String(r.id),
      name: String(r.name),
      transport: isMcpTransport(rawTransport) ? rawTransport : "http",
      url: r.url ? String(r.url) : null,
      command: r.command ? String(r.command) : null,
      args,
      headers,
      enabled: Boolean(r.enabled),
      autoApproveReadOnly: Boolean(r.auto_approve_read_only),
      status: String(r.status ?? "disabled") as ConnectorHealth,
      tools,
      lastSyncAt: r.last_sync_at ? String(r.last_sync_at) : null,
      lastError: r.last_error ? String(r.last_error) : null,
      createdAt: String(r.created_at),
    };
  }

  listMcpServers(): McpServerState[] {
    const rows = this.db
      .query("SELECT * FROM mcp_servers ORDER BY created_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapMcpServer(r));
  }

  getMcpServer(id: string): McpServerState | null {
    const row = this.db
      .query("SELECT * FROM mcp_servers WHERE id = ?")
      .get(id) as Record<string, unknown> | null;
    return row ? this.mapMcpServer(row) : null;
  }

  findMcpServerByName(name: string): McpServerState | null {
    const lower = name.trim().toLowerCase();
    const row = this.db
      .query("SELECT * FROM mcp_servers WHERE lower(name) = ? LIMIT 1")
      .get(lower) as Record<string, unknown> | null;
    return row ? this.mapMcpServer(row) : null;
  }

  createMcpServer(input: {
    name: string;
    transport: McpTransport;
    url?: string | null;
    command?: string | null;
    args?: string[];
    headers?: Record<string, string>;
    enabled?: boolean;
    autoApproveReadOnly?: boolean;
  }): McpServerState {
    const id = `mcp_${randomUUID().slice(0, 8)}`;
    const now = nowIso();
    const enabled = input.enabled !== false;
    this.db
      .query(
        `INSERT INTO mcp_servers
         (id, name, transport, url, command, args_json, headers_json, enabled, auto_approve_read_only, status, tools_json, last_sync_at, last_error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', NULL, NULL, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        input.transport,
        input.url?.trim() || null,
        input.command?.trim() || null,
        JSON.stringify(input.args ?? []),
        JSON.stringify(input.headers ?? {}),
        enabled ? 1 : 0,
        input.autoApproveReadOnly !== false ? 1 : 0,
        enabled ? "ok" : "disabled",
        now,
      );
    return this.getMcpServer(id)!;
  }

  updateMcpServer(
    id: string,
    patch: Partial<{
      name: string;
      transport: McpTransport;
      url: string | null;
      command: string | null;
      args: string[];
      headers: Record<string, string>;
      enabled: boolean;
      autoApproveReadOnly: boolean;
      status: ConnectorHealth;
      tools: McpToolInfo[];
      lastSyncAt: string | null;
      lastError: string | null;
    }>,
  ): McpServerState | null {
    const cur = this.getMcpServer(id);
    if (!cur) return null;

    const enabled = patch.enabled !== undefined ? patch.enabled : cur.enabled;
    const status: ConnectorHealth =
      patch.status !== undefined
        ? patch.status
        : !enabled
          ? "disabled"
          : cur.status === "disabled"
            ? "ok"
            : cur.status;

    this.db
      .query(
        `UPDATE mcp_servers
         SET name = ?, transport = ?, url = ?, command = ?, args_json = ?, headers_json = ?,
             enabled = ?, auto_approve_read_only = ?, status = ?, tools_json = ?,
             last_sync_at = ?, last_error = ?
         WHERE id = ?`,
      )
      .run(
        patch.name?.trim() || cur.name,
        patch.transport ?? cur.transport,
        patch.url !== undefined ? patch.url : cur.url,
        patch.command !== undefined ? patch.command : cur.command,
        JSON.stringify(patch.args ?? cur.args),
        JSON.stringify(patch.headers ?? cur.headers),
        enabled ? 1 : 0,
        patch.autoApproveReadOnly !== undefined
          ? patch.autoApproveReadOnly
            ? 1
            : 0
          : cur.autoApproveReadOnly
            ? 1
            : 0,
        status,
        JSON.stringify(patch.tools ?? cur.tools),
        patch.lastSyncAt !== undefined ? patch.lastSyncAt : cur.lastSyncAt,
        patch.lastError !== undefined ? patch.lastError : cur.lastError,
        id,
      );
    return this.getMcpServer(id);
  }

  deleteMcpServer(id: string): boolean {
    const res = this.db.query("DELETE FROM mcp_servers WHERE id = ?").run(id);
    return res.changes > 0;
  }

  // ==================== CONNECTOR SNAPSHOTS ====================

  getConnectorSnapshot<T>(key: string): { payload: T; updatedAt: string } | null {
    const row = this.db
      .query("SELECT payload_json, updated_at FROM connector_snapshots WHERE key = ?")
      .get(key) as { payload_json: string; updated_at: string } | null;
    if (!row) return null;
    try {
      return {
        payload: JSON.parse(row.payload_json) as T,
        updatedAt: String(row.updated_at),
      };
    } catch {
      return null;
    }
  }

  setConnectorSnapshot(key: string, payload: unknown): void {
    this.db
      .query(
        `INSERT INTO connector_snapshots (key, payload_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(payload), nowIso());
  }

  getPersonalContextSnapshot(): PersonalContextSnapshot {
    const empty = createEmptyPersonalContext();
    const cal = this.getConnectorSnapshot<{
      events?: CalendarEventSummary[];
      conflicts?: CalendarConflict[];
    }>("calendar");
    const gm = this.getConnectorSnapshot<{
      messages?: GmailMessageSummary[];
      unreadCount?: number;
    }>("gmail");

    return {
      calendar: {
        events: Array.isArray(cal?.payload?.events) ? cal.payload.events : empty.calendar.events,
        conflicts: Array.isArray(cal?.payload?.conflicts)
          ? cal.payload.conflicts
          : empty.calendar.conflicts,
        syncedAt: cal?.updatedAt ?? null,
      },
      gmail: {
        messages: Array.isArray(gm?.payload?.messages)
          ? gm.payload.messages
          : empty.gmail.messages,
        unreadCount:
          typeof gm?.payload?.unreadCount === "number"
            ? gm.payload.unreadCount
            : 0,
        syncedAt: gm?.updatedAt ?? null,
      },
    };
  }

  // ==================== PENDING APPROVAL ACTIONS ====================

  private mapPendingAction(r: Record<string, unknown>): PendingAction {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(String(r.payload_json ?? "{}")) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    return {
      id: String(r.id),
      kind: String(r.kind) as PendingActionKind,
      title: String(r.title),
      summary: String(r.summary ?? ""),
      payload,
      status: String(r.status ?? "pending") as PendingActionStatus,
      resultText: r.result_text ? String(r.result_text) : null,
      createdAt: String(r.created_at),
      resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
    };
  }

  listPendingActions(limit = 40): PendingAction[] {
    const rows = this.db
      .query(
        `SELECT * FROM pending_actions
         ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC
         LIMIT ?`,
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapPendingAction(r));
  }

  getPendingAction(id: string): PendingAction | null {
    const row = this.db
      .query("SELECT * FROM pending_actions WHERE id = ?")
      .get(id) as Record<string, unknown> | null;
    return row ? this.mapPendingAction(row) : null;
  }

  createPendingAction(input: {
    kind: PendingActionKind;
    title: string;
    summary: string;
    payload: Record<string, unknown>;
  }): PendingAction {
    const id = `act_${randomUUID().slice(0, 8)}`;
    const now = nowIso();
    this.db
      .query(
        `INSERT INTO pending_actions
         (id, kind, title, summary, payload_json, status, result_text, created_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`,
      )
      .run(
        id,
        input.kind,
        input.title.trim(),
        input.summary.trim(),
        JSON.stringify(input.payload),
        now,
      );
    return this.getPendingAction(id)!;
  }

  updatePendingAction(
    id: string,
    patch: {
      status?: PendingActionStatus;
      resultText?: string | null;
    },
  ): PendingAction | null {
    const cur = this.getPendingAction(id);
    if (!cur) return null;
    const status = patch.status ?? cur.status;
    const resolvedAt =
      status !== "pending" ? cur.resolvedAt ?? nowIso() : cur.resolvedAt;
    this.db
      .query(
        `UPDATE pending_actions
         SET status = ?, result_text = ?, resolved_at = ?
         WHERE id = ?`,
      )
      .run(
        status,
        patch.resultText !== undefined ? patch.resultText : cur.resultText,
        resolvedAt,
        id,
      );
    return this.getPendingAction(id);
  }

  // ==================== SCHEDULES ====================

  private mapSchedule(r: Record<string, unknown>): AgentSchedule {
    return {
      id: String(r.id),
      title: String(r.title),
      kind: String(r.kind) as ScheduleKind,
      action: String(r.action) as ScheduleAction,
      prompt: String(r.prompt ?? ""),
      cronExpr: r.cron_expr ? String(r.cron_expr) : null,
      nextRunAt: r.next_run_at ? String(r.next_run_at) : null,
      enabled: Boolean(r.enabled),
      createdBy: String(r.created_by) as ScheduleOrigin,
      goalId: r.goal_id ? String(r.goal_id) : null,
      lastRunAt: r.last_run_at ? String(r.last_run_at) : null,
      lastStatus: r.last_status ? (String(r.last_status) as "ok" | "error") : null,
      createdAt: String(r.created_at),
    };
  }

  listSchedules(): AgentSchedule[] {
    const rows = this.db
      .query("SELECT * FROM schedules ORDER BY enabled DESC, created_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapSchedule(r));
  }

  getSchedule(id: string): AgentSchedule | null {
    const row = this.db
      .query("SELECT * FROM schedules WHERE id = ?")
      .get(id) as Record<string, unknown> | null;
    return row ? this.mapSchedule(row) : null;
  }

  createSchedule(input: {
    id?: string;
    title: string;
    kind: ScheduleKind;
    action?: ScheduleAction;
    prompt?: string;
    cronExpr?: string | null;
    nextRunAt?: string | null;
    enabled?: boolean;
    createdBy?: ScheduleOrigin;
    goalId?: string | null;
  }): AgentSchedule {
    const id = input.id ?? `sc_${randomUUID().slice(0, 8)}`;
    const now = nowIso();
    this.db
      .query(
        `INSERT INTO schedules
         (id, title, kind, action, prompt, cron_expr, next_run_at, enabled, created_by, goal_id, last_run_at, last_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(
        id,
        input.title.trim(),
        input.kind,
        input.action ?? "orchestrator_prompt",
        input.prompt?.trim() ?? "",
        input.cronExpr?.trim() || null,
        input.nextRunAt ?? null,
        input.enabled === false ? 0 : 1,
        input.createdBy ?? "user",
        input.goalId ?? null,
        now,
      );
    return this.getSchedule(id)!;
  }

  updateSchedule(
    id: string,
    patch: Partial<{
      title: string;
      prompt: string;
      cronExpr: string | null;
      nextRunAt: string | null;
      enabled: boolean;
      lastRunAt: string | null;
      lastStatus: "ok" | "error" | null;
    }>,
  ): AgentSchedule | null {
    const cur = this.getSchedule(id);
    if (!cur) return null;

    this.db
      .query(
        `UPDATE schedules
         SET title = ?, prompt = ?, cron_expr = ?, next_run_at = ?, enabled = ?,
             last_run_at = ?, last_status = ?
         WHERE id = ?`,
      )
      .run(
        patch.title?.trim() || cur.title,
        patch.prompt !== undefined ? patch.prompt : cur.prompt,
        patch.cronExpr !== undefined ? patch.cronExpr : cur.cronExpr,
        patch.nextRunAt !== undefined ? patch.nextRunAt : cur.nextRunAt,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled ? 1 : 0,
        patch.lastRunAt !== undefined ? patch.lastRunAt : cur.lastRunAt,
        patch.lastStatus !== undefined ? patch.lastStatus : cur.lastStatus,
        id,
      );
    return this.getSchedule(id);
  }

  deleteSchedule(id: string): boolean {
    const res = this.db.query("DELETE FROM schedules WHERE id = ?").run(id);
    return res.changes > 0;
  }

  listDueSchedules(now = nowIso()): AgentSchedule[] {
    const rows = this.db
      .query(
        `SELECT * FROM schedules
         WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
         ORDER BY next_run_at ASC`,
      )
      .all(now) as Record<string, unknown>[];
    return rows.map((r) => this.mapSchedule(r));
  }

  // ==================== MEMORY SIGNALS ====================

  addMemorySignal(input: {
    kind: MemorySignal["kind"];
    summary: string;
    detail?: string;
  }): MemorySignal {
    const id = `ms_${randomUUID().slice(0, 8)}`;
    const createdAt = nowIso();
    this.db
      .query(
        `INSERT INTO memory_signals (id, kind, summary, detail, processed, created_at)
         VALUES (?, ?, ?, ?, 0, ?)`,
      )
      .run(id, input.kind, input.summary.trim(), input.detail?.trim() ?? "", createdAt);
    return {
      id,
      kind: input.kind,
      summary: input.summary.trim(),
      detail: input.detail?.trim() ?? "",
      processed: false,
      createdAt,
    };
  }

  listUnprocessedMemorySignals(limit = 40): MemorySignal[] {
    const rows = this.db
      .query(
        "SELECT * FROM memory_signals WHERE processed = 0 ORDER BY created_at ASC LIMIT ?",
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind) as MemorySignal["kind"],
      summary: String(r.summary),
      detail: String(r.detail ?? ""),
      processed: Boolean(r.processed),
      createdAt: String(r.created_at),
    }));
  }

  countUnprocessedMemorySignals(): number {
    const row = this.db
      .query("SELECT COUNT(*) as c FROM memory_signals WHERE processed = 0")
      .get() as { c: number };
    return Number(row?.c ?? 0);
  }

  markMemorySignalsProcessed(ids: string[]): void {
    if (ids.length === 0) return;
    const stmt = this.db.query("UPDATE memory_signals SET processed = 1 WHERE id = ?");
    const tx = this.db.transaction((list: string[]) => {
      for (const id of list) {
        stmt.run(id);
      }
    });
    tx(ids);
  }

  // ==================== OBSERVABILITY TRACES ====================

  private mapTrace(r: Record<string, unknown>): RunTrace {
    return {
      id: String(r.id),
      kind: String(r.kind) as TraceKind,
      trigger: String(r.trigger) as TraceTrigger,
      surface: String(r.surface) as SurfaceId,
      provider: r.provider ? (String(r.provider) as ProviderId) : null,
      model: r.model ? String(r.model) : null,
      effort: r.effort ? (String(r.effort) as EffortLevel) : null,
      threadId: r.thread_id ? String(r.thread_id) : null,
      goalId: r.goal_id ? String(r.goal_id) : null,
      scheduleId: r.schedule_id ? String(r.schedule_id) : null,
      status: String(r.status) as TraceStatus,
      durationMs: Number(r.duration_ms ?? 0),
      inputTokens: r.input_tokens === null ? null : Number(r.input_tokens),
      outputTokens: r.output_tokens === null ? null : Number(r.output_tokens),
      costUsd: r.cost_usd === null ? null : Number(r.cost_usd),
      summary: String(r.summary ?? ""),
      error: r.error ? String(r.error) : null,
      createdAt: String(r.created_at),
      finishedAt: r.finished_at ? String(r.finished_at) : null,
    };
  }

  createTrace(input: {
    kind: TraceKind;
    trigger: TraceTrigger;
    surface?: SurfaceId;
    provider?: ProviderId | null;
    model?: string | null;
    effort?: EffortLevel | null;
    threadId?: string | null;
    goalId?: string | null;
    scheduleId?: string | null;
    summary?: string;
  }): RunTrace {
    const id = `tr_${randomUUID().slice(0, 8)}`;
    const now = nowIso();
    this.db
      .query(
        `INSERT INTO run_traces
         (id, kind, trigger, surface, provider, model, effort, thread_id, goal_id, schedule_id, status, duration_ms, summary, created_at, simulated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', 0, ?, ?, ?)`,
      )
      .run(
        id,
        input.kind,
        input.trigger,
        input.surface ?? "system",
        input.provider ?? null,
        input.model ?? null,
        input.effort ?? null,
        input.threadId ?? null,
        input.goalId ?? null,
        input.scheduleId ?? null,
        input.summary?.trim() ?? "",
        now,
        Number(this.traceDemo),
      );
    const row = this.db
      .query("SELECT * FROM run_traces WHERE id = ?")
      .get(id) as Record<string, unknown>;
    return this.mapTrace(row);
  }

  finishTrace(
    id: string,
    patch: {
      status: TraceStatus;
      durationMs?: number;
      inputTokens?: number | null;
      outputTokens?: number | null;
      costUsd?: number | null;
      summary?: string;
      error?: string | null;
    },
  ): RunTrace | null {
    const existing = this.db
      .query("SELECT * FROM run_traces WHERE id = ?")
      .get(id) as Record<string, unknown> | null;
    if (!existing) return null;

    const finishedAt = nowIso();
    this.db
      .query(
        `UPDATE run_traces
         SET status = ?, duration_ms = ?, input_tokens = ?, output_tokens = ?,
             cost_usd = ?, summary = ?, error = ?, finished_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.status,
        patch.durationMs ?? Number(existing.duration_ms ?? 0),
        patch.inputTokens !== undefined
          ? patch.inputTokens
          : (existing.input_tokens as number | null),
        patch.outputTokens !== undefined
          ? patch.outputTokens
          : (existing.output_tokens as number | null),
        patch.costUsd !== undefined
          ? patch.costUsd
          : (existing.cost_usd as number | null),
        patch.summary !== undefined ? patch.summary : String(existing.summary ?? ""),
        patch.error !== undefined ? patch.error : (existing.error as string | null),
        finishedAt,
        id,
      );

    const updated = this.db
      .query("SELECT * FROM run_traces WHERE id = ?")
      .get(id) as Record<string, unknown>;
    return this.mapTrace(updated);
  }

  listTraces(limit = 50): RunTrace[] {
    const rows = this.db
      .query("SELECT * FROM run_traces ORDER BY created_at DESC LIMIT ?")
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapTrace(r));
  }

  getLastDreamAt(): string | null {
    const row = this.db
      .query(
        "SELECT finished_at FROM run_traces WHERE kind = 'dreaming' AND status = 'ok' ORDER BY finished_at DESC LIMIT 1",
      )
      .get() as { finished_at: string | null } | null;
    return row?.finished_at ?? null;
  }

  getTodayCostUsd(): number {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const row = this.db
      .query(
        "SELECT COALESCE(SUM(cost_usd), 0) as total FROM run_traces WHERE created_at >= ? AND cost_usd IS NOT NULL AND simulated=0",
      )
      .get(startOfDay.toISOString()) as { total: number } | null;
    return Number(row?.total ?? 0);
  }

  isClosed(): boolean {
    return this.closed;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
