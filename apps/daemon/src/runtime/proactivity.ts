import { randomUUID } from "node:crypto";
import {
  RULE_ACTIONS,
  TRIGGERS,
  type AutomationRule,
  type AutomationRun,
  type ProactivityState,
  type RuleDraft,
  type PullRequestSource,
  type Trigger,
} from "@agente-proactivo/shared";
import type { Store } from "../db";
import type { EventHub } from "../events";
import { Attention } from "./attention";
import { Commitments } from "./commitments";
import { Opportunities } from "./opportunities";

export interface RuleEvent {
  watchId?: string;
  pr?: PullRequestSource;
  feedback?: string;
  draftOnly?: boolean;
  sender?: string;
  repo?: string;
  trigger: Trigger;
  key: string;
  title: string;
  detail: string;
}

export function validateRule(raw: Partial<RuleDraft>): RuleDraft {
  if (
    !raw ||
    typeof raw.trigger !== "string" ||
    !Object.hasOwn(TRIGGERS, raw.trigger) ||
    typeof raw.action !== "string" ||
    !Object.hasOwn(RULE_ACTIONS, raw.action)
  ) {
    throw new Error("Evento o acción no admitidos.");
  }
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const template = typeof raw.template === "string" ? raw.template.trim() : "{titulo}";
  const contains = typeof raw.contains === "string" ? raw.contains.trim() : "";
  const cooldownMinutes = raw.cooldownMinutes ?? 0;
  const delayHours = raw.delayHours ?? (raw.action === "commitment" ? 24 : 0);
  if (
    !name ||
    name.length > 100 ||
    !template ||
    template.length > 240 ||
    contains.length > 120 ||
    !Number.isInteger(cooldownMinutes) ||
    cooldownMinutes < 0 ||
    cooldownMinutes > 10080 ||
    !Number.isInteger(delayHours) ||
    delayHours < 0 ||
    delayHours > 8760
  ) {
    throw new Error("Revisá el nombre, el texto y los intervalos de la regla.");
  }
  if (raw.trigger.endsWith(".due") && raw.action !== "notify") {
    throw new Error("Un vencimiento solo puede generar avisos para evitar recordatorios en bucle.");
  }
  if (raw.action === "commitment" && !delayHours)
    throw new Error("El seguimiento requiere al menos una hora de plazo.");
  if (
    raw.exactMatch &&
    !(
      (raw.exactMatch === "sender" &&
        raw.trigger === "gmail.received" &&
        /^[^\s<>@]+@[^\s<>@]+$/.test(contains)) ||
      (raw.exactMatch === "repo" &&
        raw.trigger.startsWith("github.") &&
        /^[\w.-]+\/[\w.-]+$/.test(contains))
    )
  )
    throw new Error("Revisá el remitente o repositorio del filtro.");
  let mission: RuleDraft["mission"];
  if (raw.action === "mission") {
    const spec = raw.mission;
    const code = raw.trigger.startsWith("github.");
    if (
      !spec ||
      typeof spec.criteria !== "string" ||
      !spec.criteria.trim() ||
      spec.criteria.length > 600 ||
      typeof spec.autoStart !== "boolean" ||
      ![0, 1, 2].includes(spec.repairLimit ?? 0) ||
      (code &&
        (raw.trigger === "github.ready_to_merge" ||
          !spec.watchId ||
          typeof spec.watchId !== "string" ||
          raw.exactMatch !== "repo")) ||
      (!code && (spec.watchId || spec.repairLimit))
    )
      throw new Error(
        "Definí el criterio de éxito y, para código, un repositorio vigilado con clon local.",
      );
    if (spec.autoStart && raw.trigger === "gmail.received" && raw.exactMatch !== "sender")
      throw new Error("Para iniciar misiones desde Gmail indicá un remitente exacto.");
    mission = {
      criteria: spec.criteria.trim(),
      autoStart: spec.autoStart,
      ...(code ? { watchId: spec.watchId, repairLimit: spec.repairLimit ?? 0 } : {}),
    };
  }
  return {
    ...(mission ? { mission } : {}),
    ...(raw.exactMatch ? { exactMatch: raw.exactMatch } : {}),
    name,
    trigger: raw.trigger,
    action: raw.action,
    template,
    contains,
    cooldownMinutes,
    delayHours,
  };
}

export function simulate(
  rule: RuleDraft,
  event: Pick<RuleEvent, "title" | "detail" | "repo" | "sender">,
) {
  const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const matches = rule.exactMatch
    ? (event[rule.exactMatch] ?? event.title).trim().toLowerCase() === rule.contains.toLowerCase()
    : normalize(`${event.title} ${event.detail}`).includes(normalize(rule.contains));
  const text = rule.template
    .replace(/\{(titulo|detalle)\}/g, (_, field) =>
      field === "titulo" ? event.title : event.detail,
    )
    .slice(0, 320)
    .trim();
  return { matches, text: text || event.title, action: rule.action };
}

export class Proactivity {
  readonly opportunities: Opportunities;
  readonly attention: Attention;
  readonly commitments: Commitments;
  constructor(
    private store: Store,
    private events: EventHub,
    private launch?: (rule: AutomationRule, event: RuleEvent, text: string) => string,
  ) {
    this.attention = new Attention(store, events, () => this.changed());
    this.commitments = new Commitments(store, events, () => this.changed());
    this.opportunities = new Opportunities(
      store,
      events,
      () => this.rules(),
      (draft) => this.saveRule(draft),
      (body) =>
        this.attention.send({
          kind: "automation",
          title: "Oportunidades en Proactividad",
          body,
        }),
      () => this.changed(),
    );
  }

  private rules(): AutomationRule[] {
    const rows = this.store.db
      .query("SELECT * FROM automation_rules ORDER BY rowid DESC")
      .all() as { id: string; draft: string; enabled: number; last_run_at: string | null }[];
    return rows.map((r) => ({
      ...JSON.parse(r.draft),
      id: r.id,
      enabled: Boolean(r.enabled),
      lastRunAt: r.last_run_at,
    }));
  }

  promptContext() {
    const tracked = this.commitments
      .list()
      .filter((c) => c.status !== "done")
      .slice(0, 10)
      .map(({ title, status, dueAt, taskId }) => ({ title, status, dueAt, taskId }));
    return [
      `Concentración: ${this.attention.reason(new Date()) ?? "inactiva"}.`,
      `Reglas configuradas: ${JSON.stringify(this.rules().slice(0, 10))}`,
      `Compromisos: ${JSON.stringify(tracked)}`,
    ].join("\n");
  }

  snapshot(): ProactivityState {
    const runs = this.store.db
      .query(
        `SELECT rule_id as ruleId,name,status,result,at
        FROM automation_runs ORDER BY rowid DESC LIMIT 25`,
      )
      .all() as AutomationRun[];
    return {
      rules: this.rules(),
      opportunities: this.opportunities.list(),
      runs,
      commitments: this.commitments.list(),
      ...this.attention.snapshot(),
    };
  }

  changed() {
    if (!this.store.isClosed())
      this.events.emit({ type: "proactivity.updated", data: this.snapshot() });
  }

  saveRule(raw: Partial<RuleDraft>, enabled = false, id?: string) {
    const draft = validateRule(raw);
    if (
      enabled &&
      draft.mission?.watchId &&
      !this.store
        .listWatched()
        .some(
          (w) =>
            w.id === draft.mission!.watchId &&
            w.localPath &&
            w.repo.toLowerCase() === draft.contains.toLowerCase(),
        )
    )
      throw new Error("Elegí un repositorio vigilado que tenga un clon local.");
    const ruleId = id ?? randomUUID();
    if (id) {
      const update = this.store.db
        .query("UPDATE automation_rules SET draft=?, enabled=? WHERE id=?")
        .run(JSON.stringify(draft), Number(enabled), id);
      if (!update.changes) throw new Error("Regla inexistente.");
    } else {
      this.store.db
        .query("INSERT INTO automation_rules(id,draft,enabled) VALUES(?,?,?)")
        .run(ruleId, JSON.stringify(draft), Number(enabled));
    }
    this.changed();
    return ruleId;
  }

  removeRule(id: string) {
    this.store.db.query("DELETE FROM automation_rules WHERE id=?").run(id);
    this.changed();
  }

  dispatch(event: RuleEvent, now = new Date()) {
    if (this.store.getConfig().paused) return false;
    let handled = false;
    for (const rule of this.rules()) {
      if (!rule.enabled || rule.trigger !== event.trigger) continue;
      if (rule.mission?.watchId && rule.mission.watchId !== event.watchId) continue;
      if (rule.exactMatch && !event[rule.exactMatch]) continue;
      const preview = simulate(rule, event);
      if (!preview.matches) continue;
      const at = now.toISOString();
      const key = `${event.trigger}:${event.key}`;
      const claim = this.store.db
        .query(
          `INSERT OR IGNORE INTO automation_runs(rule_id,event_key,name,status,result,at)
        VALUES(?,?,?,'error','Ejecución interrumpida',?)`,
        )
        .run(rule.id, key, rule.name, at);
      if (!claim.changes) {
        if (rule.action === "mission") handled = true;
        continue;
      }
      let status: AutomationRun["status"] = "ok";
      let result = `${RULE_ACTIONS[rule.action]} · ${preview.text}`;
      if (
        rule.lastRunAt &&
        now.getTime() - Date.parse(rule.lastRunAt) < rule.cooldownMinutes * 60_000
      ) {
        status = "skipped";
        result = `Dentro del intervalo mínimo · ${event.title}`;
      } else {
        try {
          const dueAt = rule.delayHours
            ? new Date(now.getTime() + rule.delayHours * 3_600_000).toISOString()
            : null;
          const sourceRef = `rule:${rule.id}:${key}`;
          if (rule.action === "mission") {
            if (!this.launch) throw new Error("El motor de misiones no está disponible.");
            result = this.launch(rule, event, preview.text);
            handled = true;
          } else if (rule.action === "notify") {
            this.attention.send({ title: rule.name, body: preview.text, kind: "automation" }, now);
          } else if (rule.action === "task") {
            this.store.createTask({
              title: preview.text,
              notes: event.detail,
              source: "agent",
              sourceRef,
              dueAt,
            });
            this.events.emit({ type: "tasks.updated", data: this.store.listTasks() });
          } else {
            this.commitments.add(
              {
                title: preview.text,
                kind: "promise",
                origin: "rule",
                sourceRef,
                evidence: event.detail,
                dueAt,
              },
              true,
              now,
            );
          }
          this.store.db
            .query("UPDATE automation_rules SET last_run_at=? WHERE id=?")
            .run(at, rule.id);
        } catch (err) {
          status = "error";
          result = err instanceof Error ? err.message : "No se pudo ejecutar la regla.";
        }
      }
      this.store.db
        .query("UPDATE automation_runs SET status=?,result=? WHERE rule_id=? AND event_key=?")
        .run(status, result, rule.id, key);
      this.changed();
    }
    return handled;
  }

  tick(now = new Date()) {
    if (this.store.isClosed() || this.store.getConfig().paused) return;
    this.attention.tick(now);
    this.opportunities.scan(now);
    if (
      this.rules().some((r) => r.enabled && r.trigger === "calendar.ended") &&
      this.store.getConnector("gcalendar")?.enabled
    ) {
      for (const e of this.store.getPersonalContextSnapshot().calendar.events) {
        const elapsed = now.getTime() - Date.parse(e.end);
        if (!e.allDay && elapsed >= 0 && elapsed <= 3_600_000) {
          this.dispatch(
            {
              trigger: "calendar.ended",
              key: `${e.id}:${e.end}`,
              title: e.title,
              detail: e.attendees.join(", "),
            },
            now,
          );
        }
      }
    }
  }
}
