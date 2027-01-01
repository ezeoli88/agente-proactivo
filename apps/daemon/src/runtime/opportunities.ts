import { randomUUID } from "node:crypto";
import type { AutomationRule, Opportunity, RuleDraft } from "@agente-proactivo/shared";
import type { Store } from "../db";
import type { EventHub } from "../events";
import { computeNextCronRun } from "./scheduler";

const norm = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const cutoff = (now: Date) => new Date(now.getTime() - 45 * 86400000).toISOString();
const weekdays = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const taskTitle = (title: string) =>
  title
    .trim()
    .replace(/\s+/g, " ")
    .replace(
      /(?:\s+[-·–])?\s+(?:hoy|ma[ñn]ana|ayer|\d{4}-\d\d-\d\d|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)$/i,
      "",
    )
    .trim();
const keyOf = (title: string) => norm(taskTitle(title));

export class Opportunities {
  private lastScan = 0;
  constructor(
    private store: Store,
    private events: EventHub,
    private rules: () => AutomationRule[],
    private saveRule: (draft: RuleDraft) => string,
    private notify: (body: string) => void,
    private changed: () => void,
  ) {}

  list(now = new Date()): Opportunity[] {
    const rows = this.store.db
      .query(
        "SELECT data FROM opportunities WHERE status='suggested' AND last_seen>=? ORDER BY last_seen DESC LIMIT 20",
      )
      .all(cutoff(now)) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data));
  }
  recordFailure(repo: string, key: string, now = new Date()) {
    if (this.store.getConfig().paused) return;
    const added = this.store.db
      .query("INSERT OR IGNORE INTO opportunity_events(event_id,repo,at) VALUES(?,?,?)")
      .run(key, repo, now.toISOString());
    if (added.changes) this.scan(now, true);
  }
  scan(now = new Date(), force = false) {
    const time = now.getTime();
    if (
      this.store.isClosed() ||
      this.store.getConfig().paused ||
      (!force && time - this.lastScan < 600000)
    )
      return;
    this.lastScan = time;
    const since = cutoff(now);
    this.store.db.query("DELETE FROM opportunity_events WHERE at<?").run(since);
    const groups = new Map<
      string,
      { kind: "inbox" | "gmail" | "ci"; label: string; dates: string[] }
    >();
    function observe(kind: "inbox" | "gmail" | "ci", label: string, date: string) {
      const normalized = kind === "inbox" ? keyOf(label) : norm(label);
      if (normalized.length < 4 || label.length > 120) return;
      const id = kind + "|" + normalized;
      let g = groups.get(id);
      if (!g) {
        g = { kind, label, dates: [] };
        groups.set(id, g);
      }
      if (
        kind === "inbox" &&
        g.dates.some((d) => new Date(d).toDateString() === new Date(date).toDateString())
      )
        return;
      g.dates.push(date);
    }
    const tasks = this.store.db
      .query(
        `SELECT title,source,source_ref,created_at,notes FROM personal_tasks
      WHERE created_at>=? AND created_at<=? AND (source='user' OR source='gmail' OR source_ref LIKE 'chat-task:%') ORDER BY created_at DESC LIMIT 2000`,
      )
      .all(since, now.toISOString()) as {
      title: string;
      source: string;
      source_ref: string | null;
      created_at: string;
      notes: string;
    }[];
    const seen = new Set<string>();
    for (const t of tasks) {
      if (t.source === "gmail") {
        if (!t.source_ref?.startsWith("gmail:") || seen.has(t.source_ref)) continue;
        seen.add(t.source_ref);
        const address = /^De: [^\n]*?([^\s<>@]+@[^\s<>@]+)/i.exec(t.notes)?.[1];
        if (address) observe("gmail", address.toLowerCase(), t.created_at);
      } else observe("inbox", t.title, t.created_at);
    }
    const failures = this.store.db
      .query("SELECT repo,at FROM opportunity_events WHERE at<=? ORDER BY at DESC LIMIT 1000")
      .all(now.toISOString()) as { repo: string; at: string }[];
    for (const f of failures) observe("ci", f.repo, f.at);
    const rules = this.rules();
    const schedules = this.store.listSchedules();
    const found: string[] = [];
    const valid = new Set<string>();
    const prev = this.store.db.query("SELECT id,pattern,status FROM opportunities").all() as {
      id: string;
      pattern: string;
      status: string;
    }[];
    const existing = new Map(prev.map((p) => [p.pattern, p]));
    for (const [pattern, g] of groups) {
      const n = g.dates.length;
      if (n < 3) continue;
      const old = existing.get(pattern);
      if (old && old.status !== "suggested") continue;
      const dates = g.dates.slice(0, 3);
      const id = old?.id ?? randomUUID();
      let data: Opportunity;
      if (g.kind === "inbox") {
        const title = taskTitle(g.label);
        if (schedules.some((s) => s.action === "inbox_task" && keyOf(s.prompt) === keyOf(title)))
          continue;
        const observations = g.dates.map((d) => new Date(d));
        const day = observations[0].getDay();
        const weekly = observations.every((d) => d.getDay() === day);
        const business = !weekly && observations.every((d) => d.getDay() > 0 && d.getDay() < 6);
        const hour = observations.map((d) => d.getHours()).sort((a, b) => a - b)[Math.floor(n / 2)];
        const cadence =
          (weekly ? "Cada " + weekdays[day] : business ? "De lunes a viernes" : "Todos los días") +
          ` a las ${String(hour).padStart(2, "0")}:00`;
        data = {
          id,
          title,
          reason: `Agregaste esta tarea en ${n} días distintos.`,
          dates,
          proposal: {
            kind: "inbox",
            title,
            cron: `0 ${hour} * * ${weekly ? day : business ? "1-5" : "*"}`,
            cadence,
          },
        };
      } else {
        const mail = g.kind === "gmail";
        const draft: RuleDraft = {
          name: (mail ? "Seguimiento de " : "Revisar CI en ") + g.label.slice(0, 70),
          trigger: mail ? "gmail.received" : "github.ci_failed",
          contains: g.label,
          action: "task",
          exactMatch: mail ? "sender" : "repo",
          template: mail ? "Revisar {titulo}" : "Investigar CI de " + g.label + " · {titulo}",
          cooldownMinutes: mail ? 0 : 60,
          delayHours: 24,
        };
        if (
          rules.some(
            (r) =>
              r.trigger === draft.trigger &&
              r.action === draft.action &&
              norm(g.label).includes(norm(r.contains)),
          )
        )
          continue;
        data = {
          id,
          title: draft.name,
          reason: mail
            ? `Agregaste ${n} correos de este remitente al Inbox.`
            : `Detecté ${n} fallos de CI distintos en este repositorio.`,
          dates,
          proposal: { kind: "rule", draft },
        };
      }
      valid.add(pattern);
      this.store.db
        .query(
          `INSERT INTO opportunities(id,pattern,data,status,last_seen) VALUES(?,?,?,'suggested',?)
        ON CONFLICT(pattern) DO UPDATE SET data=excluded.data,last_seen=excluded.last_seen`,
        )
        .run(id, pattern, JSON.stringify(data), dates[0]);
      if (!old) found.push(data.title);
    }
    let removed = false;
    for (const row of prev)
      if (row.status === "suggested" && !valid.has(row.pattern)) {
        this.store.db.query("DELETE FROM opportunities WHERE id=?").run(row.id);
        removed = true;
      }
    if (found.length)
      this.notify(
        found.length === 1
          ? found[0]
          : `${found.length} patrones nuevos para revisar en Proactividad.`,
      );
    if (found.length || removed || valid.size) this.changed();
  }
  decide(id: string, action: "dismiss" | "draft") {
    if (action !== "dismiss" && action !== "draft") throw new Error("Decisión inválida.");
    const item = this.list().find((row) => row.id === id);
    if (!item) throw new Error("Esta oportunidad ya no está disponible.");
    const proposal = item.proposal;
    let draftId: string | undefined;
    this.store.db.transaction(() => {
      const claimed = this.store.db
        .query("UPDATE opportunities SET status=? WHERE id=? AND status='suggested'")
        .run(action, id);
      if (!claimed.changes) throw new Error("Oportunidad ya resuelta.");
      if (action === "dismiss") return;
      if (proposal.kind === "rule") draftId = this.saveRule(proposal.draft);
      else {
        const next = computeNextCronRun(proposal.cron);
        if (!next) throw new Error("No se pudo calcular la próxima fecha.");
        draftId = this.store.createSchedule({
          title: proposal.title,
          action: "inbox_task",
          prompt: proposal.title,
          kind: "cron",
          cronExpr: proposal.cron,
          nextRunAt: next,
          enabled: false,
          createdBy: "agent",
        }).id;
      }
    })();
    if (action === "draft" && proposal.kind === "inbox")
      this.events.emit({ type: "schedules.updated", data: this.store.listSchedules() });
    this.changed();
    return { draftId };
  }
}
