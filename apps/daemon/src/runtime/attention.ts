import { randomUUID } from "node:crypto";
import type {
  AlertAction,
  AlertTarget,
  FocusSettings,
  NotificationKind,
} from "@agente-proactivo/shared";
import type { Store } from "../db";
import type { EventHub } from "../events";

export interface Alert {
  title: string;
  body: string;
  kind: NotificationKind;
  threadId?: string;
  urgent?: boolean;
  target?: AlertTarget;
}

const DEFAULTS: FocusSettings = {
  until: null,
  quietHours: false,
  start: "22:00",
  end: "08:00",
  meetings: false,
  allowUrgent: true,
  adaptive: true,
  scanSent: false,
};
const HOUR = 3_600_000;
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

const payloadLabels: Record<string, string> = {
  to: "Para",
  cc: "CC",
  bcc: "CCO",
  subject: "Asunto",
  body: "Mensaje",
  messageId: "Mensaje original",
  threadId: "Hilo",
  eventId: "Evento",
  title: "Título",
  start: "Inicio",
  end: "Fin",
  location: "Lugar",
  attendees: "Invitados",
  description: "Descripción",
  server: "Servidor",
  serverId: "ID de servidor",
  tool: "Herramienta",
  args: "Argumentos",
};

function describePayload(data: Record<string, unknown>) {
  return Object.entries(data)
    .filter(([field]) => field !== "action")
    .map(([field, value]) => {
      const label = Object.hasOwn(payloadLabels, field) ? payloadLabels[field] : field;
      return `${label}: ${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`;
    })
    .join("\n");
}

export function inQuietHours(settings: FocusSettings, now: Date): boolean {
  if (!settings.quietHours) return false;
  const time = [now.getHours(), now.getMinutes()].map((v) => String(v).padStart(2, "0")).join(":");
  const { start, end } = settings;
  return start < end ? time >= start && time < end : time >= start || time < end;
}

// Keep undelivered alerts out of the replay stream. IDs are assigned only on delivery.
export class Attention {
  private scores: Partial<Record<NotificationKind, number>>;
  private prefs: FocusSettings;
  private lastReason: string | null;

  constructor(
    private store: Store,
    private events: EventHub,
    private changed: () => void,
  ) {
    const row = store.db.query("SELECT settings,scores FROM focus_state WHERE id=1").get() as {
      settings: string;
      scores: string;
    } | null;
    this.prefs = { ...DEFAULTS, ...(row ? JSON.parse(row.settings) : {}) };
    this.scores = row ? JSON.parse(row.scores) : {};
    this.lastReason = this.reason(new Date());
  }

  get settings() {
    return this.prefs;
  }

  private save() {
    this.store.db
      .query("INSERT OR REPLACE INTO focus_state(id,settings,scores) VALUES (1,?,?)")
      .run(JSON.stringify(this.prefs), JSON.stringify(this.scores));
  }

  configure(patch: Partial<FocusSettings>, reset = false, now = new Date()) {
    const next = { ...this.prefs };
    for (const k of ["quietHours", "meetings", "allowUrgent", "adaptive", "scanSent"] as const) {
      if (patch[k] === undefined) continue;
      if (typeof patch[k] !== "boolean") throw new Error("Opción de concentración inválida.");
      next[k] = patch[k];
    }
    for (const k of ["start", "end"] as const) {
      if (patch[k] === undefined) continue;
      if (typeof patch[k] !== "string" || !timePattern.test(patch[k]))
        throw new Error("Usá una hora válida.");
      next[k] = patch[k];
    }
    if (next.quietHours && next.start === next.end) throw new Error("Elegí dos horas distintas.");
    if (patch.until !== undefined) {
      if (
        patch.until !== null &&
        (typeof patch.until !== "string" || !Number.isFinite(Date.parse(patch.until)))
      ) {
        throw new Error("Fin de concentración inválido.");
      }
      next.until =
        patch.until && Date.parse(patch.until) > now.getTime()
          ? new Date(patch.until).toISOString()
          : null;
    }
    this.prefs = next;
    if (reset) this.scores = {};
    this.save();
    this.tick(now);
    this.changed();
  }

  reason(now: Date) {
    if (this.prefs.until && Date.parse(this.prefs.until) > now.getTime()) return "Concentración";
    if (inQuietHours(this.prefs, now)) return "Horario de silencio";
    if (
      this.prefs.meetings &&
      this.store.getConnector("gcalendar")?.enabled &&
      this.store
        .getPersonalContextSnapshot()
        .calendar.events.some(
          (e) =>
            !e.allDay && Date.parse(e.start) <= now.getTime() && now.getTime() < Date.parse(e.end),
        )
    ) {
      return "En reunión";
    }
    return null;
  }

  snapshot(now = new Date()) {
    const { count } = this.store.db
      .query("SELECT count(*) AS count FROM deferred_alerts")
      .get() as { count: number };
    const recent = this.store
      .listNotificationsSince(this.store.getLatestNotificationId() - 20, 20)
      .notifications.reverse();
    for (const n of recent) {
      if (n.interaction?.target && !this.actions(n.interaction.target).length)
        n.interaction.actions = [];
    }
    return {
      settings: this.prefs,
      focusReason: this.reason(now),
      deferred: count,
      recent,
      grouped: (Object.keys(this.scores) as NotificationKind[]).filter((k) => this.grouped(k)),
    };
  }

  private grouped(kind: NotificationKind) {
    return this.prefs.adaptive && (this.scores[kind] ?? 0) >= 2;
  }

  private learn(kind: NotificationKind, later: boolean) {
    if (!this.prefs.adaptive) return;
    this.scores[kind] = later ? Math.min(3, (this.scores[kind] ?? 0) + 1) : 0;
    this.save();
  }

  feedback(id: number, value: "useful" | "later") {
    const n = this.store.getNotification(id);
    if (!n?.interaction || n.interaction.feedback || n.kind === "digest")
      throw new Error("Aviso ya valorado o inexistente.");
    n.interaction.feedback = value;
    this.store.updateInteraction(id, n.interaction);
    this.learn(n.kind, value === "later");
    this.changed();
  }

  private defer(alert: Alert, releaseAt: string | null) {
    this.store.db
      .query("INSERT INTO deferred_alerts(payload, release_at) VALUES (?,?)")
      .run(JSON.stringify(alert), releaseAt);
  }

  send(alert: Alert, now = new Date()) {
    if (this.store.getConfig().paused) return;
    const priority = alert.urgent && this.prefs.allowUrgent;
    if (!priority && this.reason(now)) {
      this.defer(alert, null);
    } else if (!priority && this.grouped(alert.kind)) {
      // Deliver the whole category at the next half-hour boundary.
      this.defer(
        alert,
        new Date((Math.floor(now.getTime() / (HOUR / 2)) + 1) * (HOUR / 2)).toISOString(),
      );
    } else {
      this.deliver(alert);
    }
    this.changed();
  }

  private deliver(alert: Alert) {
    const n = this.store.recordNotification({
      ...alert,
      interaction: {
        key: randomUUID(),
        target: alert.target,
        actions: this.actions(alert.target),
      },
    });
    this.events.emit({ type: "notification", data: n });
  }

  tick(now = new Date()) {
    if (this.store.getConfig().paused) return;
    const reason = this.reason(now);
    let changed = reason !== this.lastReason;
    this.lastReason = reason;
    if (this.prefs.until && Date.parse(this.prefs.until) <= now.getTime()) {
      this.prefs = { ...this.prefs, until: null };
      this.save();
      changed = true;
    }
    if (!reason) {
      const rows = this.store.db
        .query(
          "SELECT id,payload FROM deferred_alerts WHERE release_at IS NULL OR release_at<=? ORDER BY id",
        )
        .all(now.toISOString()) as { id: number; payload: string }[];
      if (rows.length) {
        const live = rows
          .map((r) => JSON.parse(r.payload) as Alert)
          .filter((a) => !a.target || this.actions(a.target).length);
        this.store.db.transaction(() => {
          if (live.length === 1) this.deliver(live[0]);
          if (live.length > 1) {
            const detail = live.map((a) => `• ${a.title} — ${a.body}`).join("\n");
            const msg = this.store.addOrchestratorMessage({
              role: "bot",
              surface: "system",
              text: `**Resumen de ${live.length} avisos**\n\n${detail}`,
            });
            this.events.emit({ type: "orchestrator.message", data: msg });
            this.deliver({
              title: `${live.length} avisos agrupados`,
              body: detail,
              kind: "digest",
            });
          }
          const remove = this.store.db.query("DELETE FROM deferred_alerts WHERE id=?");
          for (const row of rows) remove.run(row.id);
        })();
        changed = true;
      }
    }
    if (changed) this.changed();
  }

  private actions(target?: AlertTarget): AlertAction[] {
    if (!target) return ["snooze"];
    if (target.kind === "task") {
      const t = this.store.getTask(target.id);
      return t?.status === "open" && t.dueAt === target.dueAt ? ["done", "snooze"] : [];
    }
    const card = this.store.getMessage(target.id)?.decisionCard;
    if (!card || card.chosen || card.rejected || card.executing) return [];
    if (card.actionType === "add_task") return ["add", "ignore", "snooze"];
    if (
      card.actionType === "approve_action" &&
      this.store.getPendingAction(String(card.payload?.actionId))?.status === "pending"
    ) {
      return ["approve", "reject", "snooze"];
    }
    if (card.actionType === "approve_thread") {
      const t = this.store.getThread(String(card.payload?.threadId));
      if (t?.status === "approval" && t.pendingCmd) return ["approve", "reject", "snooze"];
    }
    return [];
  }

  details(id: number, key: string) {
    const n = this.store.getNotification(id);
    if (!n?.interaction || n.interaction.key !== key) return null;
    const { target } = n.interaction;
    const actions = n.interaction.actions.filter((a) => this.actions(target).includes(a));
    let detail = n.body;
    if (target?.kind === "decision") {
      const card = this.store.getMessage(target.id)?.decisionCard;
      if (card) {
        detail = [card.question, ...(card.detailLines ?? [])].join("\n");
        if (card.actionType === "approve_action") {
          const pending = this.store.getPendingAction(String(card.payload?.actionId));
          if (pending)
            detail = card.question.replace(/[*`]/g, "") + "\n\n" + describePayload(pending.payload);
        } else if (card.actionType === "approve_thread") {
          const thread = this.store.getThread(String(card.payload?.threadId));
          if (thread?.pendingCmd) detail += "\n\n" + thread.pendingCmd;
        }
      }
    } else if (target) {
      const task = this.store.getTask(target.id);
      if (task)
        detail = [
          task.title,
          task.notes,
          task.dueAt ? new Date(task.dueAt).toLocaleString("es-AR") : "",
        ]
          .filter(Boolean)
          .join("\n");
    }
    return { title: n.title, detail, actions };
  }

  // The client selects a verb only. Resolve its target from the original persisted alert.
  async act(
    id: number,
    key: string,
    action: AlertAction,
    decide: (messageId: string, accept: boolean) => Promise<void>,
    now = new Date(),
  ) {
    const n = this.store.getNotification(id);
    if (
      this.store.getConfig().paused ||
      !n?.interaction ||
      n.interaction.key !== key ||
      !n.interaction.actions.includes(action) ||
      !this.actions(n.interaction.target).includes(action)
    ) {
      throw new Error("Aviso vencido, acción ya resuelta o agente pausado.");
    }
    const { target } = n.interaction;
    const later = action === "snooze" || action === "ignore";
    // Claim before the first await so two devices cannot execute the same decision twice.
    this.store.db.transaction(() => {
      this.store.updateInteraction(id, { ...n.interaction!, actions: [] });
      if (action === "snooze") {
        const dueAt = new Date(now.getTime() + HOUR).toISOString();
        if (target?.kind === "task") this.store.updateTask(target.id, { dueAt });
        else
          this.defer(
            { title: n.title, body: n.body, kind: n.kind, threadId: n.threadId, target },
            dueAt,
          );
      } else if (action === "done" && target?.kind === "task") {
        this.store.updateTask(target.id, { status: "done" });
      }
      if (n.kind !== "digest" && !n.interaction?.feedback && action !== "reject")
        this.learn(n.kind, later);
    })();
    try {
      if (target?.kind === "task")
        this.events.emit({ type: "tasks.updated", data: this.store.listTasks() });
      if (target?.kind === "decision" && action !== "snooze") {
        await decide(target.id, action === "approve" || action === "add");
      }
    } finally {
      this.changed();
    }
  }
}
