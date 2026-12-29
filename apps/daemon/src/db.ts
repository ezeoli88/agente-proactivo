import { Database } from "bun:sqlite";
import { randomBytes, randomUUID } from "node:crypto";
import {
  findModelOption,
  isProviderId,
  normalizeEffortForModel,
  type AgentGoal,
  type AgentSchedule,
  type AgentThread,
  type BotConfig,
  type DecisionCard,
  type EffortLevel,
  type GoalStatus,
  type MemorySignal,
  type MobileInstallCard,
  type ModelCatalogMap,
  type OrchestratorActionResult,
  type OrchestratorMessage,
  type ProviderId,
  type RunTrace,
  type ScheduleAction,
  type ScheduleKind,
  type ScheduleOrigin,
  type SphereFinish,
  type SurfaceId,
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
  private closed = false;

  constructor(dbPath: string) {
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
    this.ensureDefaults();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bot_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        name TEXT NOT NULL,
        finish TEXT NOT NULL,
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
        repo TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        progress_note TEXT NOT NULL DEFAULT '',
        cadence_minutes INTEGER NOT NULL DEFAULT 1440,
        last_checked_at TEXT,
        next_check_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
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
    const cfgCols = this.getTableColumns("bot_config");
    let addedThreadCols = false;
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
  }

  private ensureDefaults(): void {
    const existing = this.db
      .query("SELECT id FROM bot_config WHERE id = 1")
      .get();
    if (!existing) {
      this.db
        .query(
          `INSERT INTO bot_config
           (id, name, finish, paused, provider, model, effort,
            thread_use_main_model, thread_provider, thread_model, thread_effort,
            poll_interval_ms, max_concurrent_threads, daily_budget_usd,
            tailscale_enabled, remote_token)
           VALUES (1, ?, ?, 0, ?, ?, ?, 1, ?, ?, ?, 120000, 3, 0, 0, ?)`,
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
    const row = this.db
      .query("SELECT * FROM bot_config WHERE id = 1")
      .get() as Record<string, unknown>;

    return {
      name: String(row.name),
      finish: String(row.finish) as SphereFinish,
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
         SET name = ?, finish = ?, paused = ?, provider = ?, model = ?, effort = ?,
             thread_use_main_model = ?, thread_provider = ?, thread_model = ?, thread_effort = ?,
             poll_interval_ms = ?, max_concurrent_threads = ?, daily_budget_usd = ?,
             tailscale_enabled = ?, remote_token = ?
         WHERE id = 1`,
      )
      .run(
        next.name,
        next.finish,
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

    return next;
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
    return (
      this.listWatched().find(
        (w) => w.repo.toLowerCase() === lower && w.prNumber === prNumber,
      ) ?? null
    );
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
        `SELECT * FROM orchestrator_messages ORDER BY created_at ASC LIMIT ?`,
      )
      .all(limit) as Record<string, unknown>[];

    return rows.map((r) => ({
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
      createdAt: String(r.created_at),
    }));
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
  }): OrchestratorMessage {
    const id = `om_${randomUUID().slice(0, 8)}`;
    const createdAt = nowIso();
    this.db
      .query(
        `INSERT INTO orchestrator_messages
         (id, role, text, follow_up_text, thread_id, goal_id, surface, decision_card_json, actions_json, mobile_card_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      createdAt,
    };
  }

  markDecisionChosen(messageId: string): OrchestratorMessage | null {
    const msg = this.listOrchestratorMessages(500).find(
      (m) => m.id === messageId,
    );
    if (!msg?.decisionCard) return null;
    const updatedCard: DecisionCard = { ...msg.decisionCard, chosen: true };
    this.db
      .query(
        "UPDATE orchestrator_messages SET decision_card_json = ? WHERE id = ?",
      )
      .run(JSON.stringify(updatedCard), messageId);
    return { ...msg, decisionCard: updatedCard };
  }

  // ==================== THREADS ====================

  listThreads(): AgentThread[] {
    const rows = this.db
      .query("SELECT * FROM threads ORDER BY updated_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.hydrateThread(r));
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

    const steps: ThreadStep[] = stepRows.map((s) => ({
      id: String(s.id),
      threadId: String(s.thread_id),
      tool: String(s.tool),
      arg: String(s.arg),
      output: String(s.output),
      diffAdd: s.diff_add === null ? undefined : Number(s.diff_add),
      diffDel: s.diff_del === null ? undefined : Number(s.diff_del),
      status: String(s.status) as "running" | "done" | "error",
      createdAt: String(s.created_at),
    }));

    const chat: ThreadChatEntry[] = chatRows.map((c) => ({
      id: String(c.id),
      threadId: String(c.thread_id),
      role: String(c.role) as "user" | "assistant" | "step",
      text: String(c.text),
      stepId: c.step_id ? String(c.step_id) : undefined,
      createdAt: String(c.created_at),
    }));

    return {
      id,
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
    return {
      id: String(r.id),
      title: String(r.title),
      description: String(r.description ?? ""),
      successCriteria: String(r.success_criteria ?? ""),
      repo: r.repo ? String(r.repo) : null,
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

    this.db
      .query(
        `INSERT INTO goals
         (id, title, description, success_criteria, repo, status, progress_note, cadence_minutes, last_checked_at, next_check_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', '', ?, NULL, ?, ?, ?)`,
      )
      .run(
        id,
        input.title.trim(),
        input.description?.trim() ?? "",
        input.successCriteria?.trim() ?? "",
        input.repo?.trim() || null,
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

    this.db
      .query(
        `UPDATE goals
         SET title = ?, description = ?, success_criteria = ?, repo = ?, status = ?,
             progress_note = ?, cadence_minutes = ?, last_checked_at = ?, next_check_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title?.trim() || cur.title,
        patch.description !== undefined ? patch.description : cur.description,
        patch.successCriteria !== undefined
          ? patch.successCriteria
          : cur.successCriteria,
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
    for (const id of ids) {
      stmt.run(id);
    }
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
         (id, kind, trigger, surface, provider, model, effort, thread_id, goal_id, schedule_id, status, duration_ms, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', 0, ?, ?)`,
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
        "SELECT COALESCE(SUM(cost_usd), 0) as total FROM run_traces WHERE created_at >= ? AND cost_usd IS NOT NULL",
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
