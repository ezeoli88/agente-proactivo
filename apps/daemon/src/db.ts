import { Database } from "bun:sqlite";
import { randomBytes, randomUUID } from "node:crypto";
import type {
  AgentThread,
  BotConfig,
  DecisionCard,
  EffortLevel,
  OrchestratorMessage,
  ProviderId,
  SphereFinish,
  ThreadChatEntry,
  ThreadStatus,
  ThreadStep,
  WatchedTarget,
  WatchHealth,
} from "@agente-proactivo/shared";

function nowIso(): string {
  return new Date().toISOString();
}

export function generateRemoteToken(): string {
  return `ap_ts_${randomBytes(18).toString("hex")}`;
}

export class Store {
  readonly db: Database;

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
        poll_interval_ms INTEGER NOT NULL DEFAULT 120000,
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
        decision_card_json TEXT,
        created_at TEXT NOT NULL
      );
    `);
  }

  private ensureDefaults(): void {
    const existing = this.db
      .query("SELECT id FROM bot_config WHERE id = 1")
      .get();
    if (!existing) {
      this.db
        .query(
          `INSERT INTO bot_config
           (id, name, finish, paused, provider, model, effort, poll_interval_ms, tailscale_enabled, remote_token)
           VALUES (1, ?, ?, 0, ?, ?, ?, 120000, 0, ?)`,
        )
        .run(
          "Koda",
          "obsidiana",
          "claude",
          "sonnet-4-6",
          "high",
          generateRemoteToken(),
        );
    }

    const msgCount = this.db
      .query("SELECT COUNT(*) as c FROM orchestrator_messages")
      .get() as { c: number };
    if (msgCount.c === 0) {
      this.addOrchestratorMessage({
        role: "bot",
        text: "Hola. Soy **Koda**, tu orquestador local de repositorios. Agrega un repo o PR en **Contexto** para que empiece a vigilar checks y reviews con `gh`, o escríbeme abajo para lanzar un hilo.",
      });
    }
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
      pollIntervalMs: Number(row.poll_interval_ms),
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
    };

    this.db
      .query(
        `UPDATE bot_config
         SET name = ?, finish = ?, paused = ?, provider = ?, model = ?, effort = ?,
             poll_interval_ms = ?, tailscale_enabled = ?, remote_token = ?
         WHERE id = 1`,
      )
      .run(
        next.name,
        next.finish,
        next.paused ? 1 : 0,
        next.provider,
        next.model,
        next.effort,
        next.pollIntervalMs,
        next.tailscaleEnabled ? 1 : 0,
        next.remoteToken,
      );

    return next;
  }

  rotateRemoteToken(): BotConfig {
    return this.updateConfig({ remoteToken: generateRemoteToken() });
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

  addWatched(input: {
    repo: string;
    prNumber?: number | null;
    localPath?: string | null;
  }): WatchedTarget {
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

  listOrchestratorMessages(limit = 100): OrchestratorMessage[] {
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
      decisionCard: r.decision_card_json
        ? (JSON.parse(String(r.decision_card_json)) as DecisionCard)
        : undefined,
      createdAt: String(r.created_at),
    }));
  }

  addOrchestratorMessage(input: {
    role: "user" | "bot";
    text: string;
    followUpText?: string;
    threadId?: string;
    decisionCard?: DecisionCard;
  }): OrchestratorMessage {
    const id = `om_${randomUUID().slice(0, 8)}`;
    const createdAt = nowIso();
    this.db
      .query(
        `INSERT INTO orchestrator_messages
         (id, role, text, follow_up_text, thread_id, decision_card_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.role,
        input.text,
        input.followUpText ?? null,
        input.threadId ?? null,
        input.decisionCard ? JSON.stringify(input.decisionCard) : null,
        createdAt,
      );

    return {
      id,
      role: input.role,
      text: input.text,
      followUpText: input.followUpText,
      threadId: input.threadId,
      decisionCard: input.decisionCard,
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
         (id, session_id, title, repo, pr_number, provider, model, effort, branch, worktree_path, status, pending_cmd, duration_ms, created_at, updated_at)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        id,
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
         SET session_id = ?, title = ?, provider = ?, model = ?, effort = ?,
             branch = ?, worktree_path = ?, status = ?, pending_cmd = ?,
             duration_ms = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.sessionId !== undefined ? patch.sessionId : cur.sessionId,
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

    // Mirror step into thread chat timeline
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

  close(): void {
    this.db.close();
  }
}
