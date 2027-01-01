import { randomUUID } from "node:crypto";
import type { Commitment, GmailMessageSummary } from "@agente-proactivo/shared";
import type { Store } from "../db";
import type { EventHub } from "../events";
import { resolveRelativeOrIsoTime } from "./scheduler";

export interface MailEvidence {
  id: string;
  threadId: string;
  date: string;
  direction: "sent" | "received";
  commitment?: "promise" | "waiting";
  summary?: string;
  dueAt?: string;
}

interface Candidate {
  kind: Commitment["kind"];
  origin: Commitment["origin"];
  title: string;
  sourceRef: string;
  dueAt?: string | null;
  evidence?: string;
  threadId?: string | null;
  messageId?: string;
  observedAt?: string;
}

export class Commitments {
  constructor(
    private store: Store,
    private events: EventHub,
    private changed: () => void,
  ) {}

  list(): Commitment[] {
    return this.store.db
      .query(
        `SELECT c.id,c.kind,c.origin,c.evidence,c.task_id AS taskId,
      coalesce(t.title,c.title) AS title,
      CASE WHEN t.id IS NULL THEN c.due_at ELSE t.due_at END AS dueAt,
      CASE WHEN t.id IS NULL THEN 'suggested' WHEN t.status='done' THEN 'done' ELSE 'open' END AS status,
      CASE WHEN t.status='done' THEN c.resolution END AS resolution
      FROM commitments c LEFT JOIN personal_tasks t ON t.id=c.task_id
      WHERE c.dismissed=0 ORDER BY status='done',dueAt`,
      )
      .all() as Commitment[];
  }

  forTask(id: string) {
    return Boolean(this.store.db.query("SELECT id FROM commitments WHERE task_id=?").get(id));
  }

  trackedThreads() {
    const rows = this.store.db
      .query(
        `SELECT DISTINCT c.thread_id AS id FROM commitments c
      JOIN personal_tasks t ON c.task_id=t.id WHERE c.kind IN ('reply','waiting')
      AND c.thread_id IS NOT NULL AND t.status='open' ORDER BY c.observed_at DESC`,
      )
      .all() as { id: string }[];
    return rows.map((r) => r.id);
  }

  add(candidate: Candidate, start = false, now = new Date()) {
    const title = candidate.title.trim().slice(0, 200);
    if (!title || !["promise", "waiting", "reply"].includes(candidate.kind))
      throw new Error("Compromiso inválido.");
    const dueAt = resolveRelativeOrIsoTime(
      candidate.dueAt || (candidate.kind === "waiting" ? "+3d" : "+1d"),
      now,
    );
    if (!dueAt) throw new Error("Fecha de seguimiento inválida.");
    const id = randomUUID();
    const res = this.store.db
      .query(
        `INSERT OR IGNORE INTO commitments
      (id,source_ref,kind,title,origin,evidence,due_at,observed_at,thread_id,message_id)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        candidate.sourceRef,
        candidate.kind,
        title,
        candidate.origin,
        candidate.evidence?.slice(0, 320) ?? "",
        dueAt,
        candidate.observedAt ?? now.toISOString(),
        candidate.threadId ?? null,
        candidate.messageId ?? null,
      );
    if (!res.changes) return;
    if (start) this.update(id, "start");
    else this.changed();
    return id;
  }

  update(
    id: string,
    operation: "dismiss" | "start" | "done" | "reopen" | "reschedule",
    date?: string,
  ) {
    const row = this.store.db
      .query("SELECT * FROM commitments WHERE id=? AND dismissed=0")
      .get(id) as {
      task_id: string | null;
      source_ref: string;
      title: string;
      evidence: string;
      due_at: string;
      origin: string;
    } | null;
    if (!row) throw new Error("El compromiso ya no está disponible.");
    const dueAt = date ? resolveRelativeOrIsoTime(date) : row.due_at;
    if (!dueAt) throw new Error("Fecha inválida.");
    if (operation === "dismiss" && !row.task_id) {
      this.store.db.query("UPDATE commitments SET dismissed=1 WHERE id=?").run(id);
    } else if (operation === "start" && !row.task_id) {
      this.store.db.transaction(() => {
        const prior = this.store.findTaskBySourceRef(row.source_ref);
        const task = prior
          ? this.store.updateTask(prior.id, { dueAt: date || !prior.dueAt ? dueAt : prior.dueAt })!
          : this.store.createTask({
              title: row.title,
              notes: row.evidence,
              dueAt,
              sourceRef: row.source_ref,
              source: row.origin === "gmail" ? "gmail" : "agent",
            });
        this.store.db.query("UPDATE commitments SET task_id=? WHERE id=?").run(task.id, id);
      })();
    } else if (
      row.task_id &&
      (operation === "done" || operation === "reopen" || (operation === "reschedule" && date))
    ) {
      this.store.updateTask(row.task_id, {
        status: operation === "done" ? "done" : "open",
        ...(operation === "reschedule" ? { dueAt } : {}),
      });
      this.store.db.query("UPDATE commitments SET resolution=NULL WHERE id=?").run(id);
    } else {
      throw new Error("Operación incompatible con el estado del compromiso.");
    }
    if (!row.task_id && row.origin === "gmail") {
      // Resolving the suggestion in the panel also retires its chat and Android buttons.
      const cards = this.store.db
        .query(
          `SELECT id FROM orchestrator_messages
        WHERE decision_card_json IS NOT NULL
        AND json_extract(decision_card_json,'$.actionType')='add_task'
        AND json_extract(decision_card_json,'$.payload.sourceRef')=?
        AND json_extract(decision_card_json,'$.chosen')=0`,
        )
        .all(row.source_ref) as { id: string }[];
      for (const card of cards) {
        const msg = this.store.markDecisionResolved(card.id, {
          chosen: true,
          rejected: operation === "dismiss",
          resultStatus: "ok",
          resultSummary:
            operation === "dismiss" ? "Seguimiento descartado" : "En seguimiento en el Inbox",
        });
        if (msg) this.events.emit({ type: "orchestrator.message.updated", data: msg });
      }
    }
    if (operation !== "dismiss")
      this.events.emit({ type: "tasks.updated", data: this.store.listTasks() });
    this.changed();
  }

  observeChat(text: string, now = new Date()) {
    // Only first-person statements, never questions, quoted instructions or model output.
    if (text.includes("?") || text.includes("\n") || text.length > 280) return;
    const statement =
      /^(?:(?:hoy|mañana|el (?:lunes|martes|miércoles|jueves|viernes|sábado|domingo))[, ]+)?(?:me comprometo a |(?:(?:le|te|les) )?promet[ií] (?:que )?|(?:(?:le|te|les) )?(?:envío|envio|mando|entrego|paso|enviaré|mandaré|entregaré|pasaré) |qued[eé] en |estoy esperando (?:la )?respuesta )(.{3,})/i.exec(
        text.trim(),
      );
    if (!statement) return;
    const waiting = /estoy esperando/i.test(text);
    const day = /\b(hoy|mañana|lunes|martes|miércoles|jueves|viernes|sábado|domingo)\b/i
      .exec(text)?.[1]
      .toLowerCase();
    const time = /\ba las? ([01]?\d|2[0-3])(?::([0-5]\d))?\b/i.exec(text);
    let dueAt: string | undefined;
    if (day || time) {
      const date = new Date(now);
      const weekday = [
        "domingo",
        "lunes",
        "martes",
        "miércoles",
        "jueves",
        "viernes",
        "sábado",
      ].indexOf(day ?? "");
      const days = day === "mañana" ? 1 : weekday >= 0 ? (weekday - now.getDay() + 7) % 7 : 0;
      date.setDate(date.getDate() + days);
      date.setHours(Number(time?.[1] ?? 18), Number(time?.[2] ?? 0), 0, 0);
      if (date <= now && day !== "hoy") date.setDate(date.getDate() + (weekday >= 0 ? 7 : 1));
      dueAt = date.toISOString();
    }
    this.add(
      {
        kind: waiting ? "waiting" : "promise",
        origin: "chat",
        dueAt,
        title: text,
        evidence: "Detectado en tu mensaje",
        sourceRef: `chat:${now.toISOString().slice(0, 10)}:${text.trim().toLowerCase()}`,
      },
      false,
      now,
    );
  }

  observeMail(messages: GmailMessageSummary[], evidence: MailEvidence[], scanSent: boolean) {
    for (const m of messages) {
      if (m.needsReply && m.id && Number.isFinite(Date.parse(m.date))) {
        this.add({
          origin: "gmail",
          kind: "reply",
          sourceRef: `gmail:${m.id}`,
          messageId: m.id,
          threadId: m.threadId,
          title: `Responder mail: ${m.subject}`,
          observedAt: m.date,
          evidence: `${m.from} · ${m.snippet}`,
        });
      }
      if (m.threadId) this.match({ ...m, threadId: m.threadId, direction: "received" });
    }
    for (const fact of evidence) {
      if (scanSent && fact.direction === "sent" && fact.commitment && fact.summary?.trim()) {
        this.add({
          origin: "gmail",
          kind: fact.commitment,
          title: fact.summary,
          evidence: `Correo enviado · ${fact.date}`,
          sourceRef: `sent:${fact.id}`,
          messageId: fact.id,
          threadId: fact.threadId,
          observedAt: fact.date,
          dueAt: fact.dueAt,
        });
      }
    }
    for (const fact of evidence) this.match(fact);
  }

  private match(fact: MailEvidence) {
    if (!fact.threadId || !fact.id || !Number.isFinite(Date.parse(fact.date))) return;
    const rows = this.store.db
      .query(
        `SELECT id,message_id,observed_at FROM commitments
      WHERE dismissed=0 AND thread_id=? AND kind=?`,
      )
      .all(fact.threadId, fact.direction === "sent" ? "reply" : "waiting") as {
      id: string;
      message_id: string;
      observed_at: string;
    }[];
    for (const row of rows) {
      if (fact.id !== row.message_id && Date.parse(fact.date) > Date.parse(row.observed_at)) {
        this.resolve(
          row.id,
          `Respuesta ${fact.direction === "sent" ? "enviada" : "recibida"} en Gmail · ${fact.date}`,
        );
      }
    }
  }

  afterReply(messageId: string) {
    const row = this.store.db
      .query("SELECT id FROM commitments WHERE kind='reply' AND message_id=? AND dismissed=0")
      .get(messageId) as { id: string } | null;
    if (row) this.resolve(row.id, "Respuesta enviada desde el agente");
  }

  private resolve(id: string, reason: string) {
    const row = this.store.db.query("SELECT task_id FROM commitments WHERE id=?").get(id) as {
      task_id: string | null;
    };
    if (row.task_id) {
      if (this.store.getTask(row.task_id)?.status !== "open") return;
      this.store.updateTask(row.task_id, { status: "done" });
      this.store.db.query("UPDATE commitments SET resolution=? WHERE id=?").run(reason, id);
      this.events.emit({ type: "tasks.updated", data: this.store.listTasks() });
      this.changed();
    } else this.update(id, "dismiss");
  }

  gmailDecision(sourceRef: string, accept: boolean) {
    const row = this.store.db
      .query("SELECT id FROM commitments WHERE source_ref=? AND task_id IS NULL AND dismissed=0")
      .get(sourceRef) as { id: string } | null;
    if (row) this.update(row.id, accept ? "start" : "dismiss");
  }
}
