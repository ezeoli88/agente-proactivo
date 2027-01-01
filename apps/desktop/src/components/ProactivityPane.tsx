import { useState } from "react";
import {
  RULE_ACTIONS,
  TRIGGERS,
  type AutomationRule,
  type Commitment,
  type FocusSettings,
  type ProactivityState,
  type RuleDraft,
  type Trigger,
  type WatchedTarget,
} from "@agente-proactivo/shared";
import { daemonApi as api } from "../lib/api";
import "./proactivity.css";

const presets: RuleDraft[] = [
  ...(["github.review_feedback", "github.ci_failed"] as const).map((trigger) => ({
    trigger,
    name: trigger === "github.ci_failed" ? "Reparar CI en un PR" : "Atender revisiones de PR",
    action: "mission" as const,
    exactMatch: "repo" as const,
    contains: "",
    template:
      trigger === "github.ci_failed"
        ? "Corregir el fallo de CI en {titulo}"
        : "Revisar observaciones en {titulo}",
    cooldownMinutes: 0,
    delayHours: 0,
    mission: {
      criteria:
        trigger === "github.ci_failed"
          ? "Resolver la causa del fallo y superar las pruebas."
          : "Justificar cada cambio solicitado, corregir lo pertinente y superar las pruebas.",
      autoStart: false,
      repairLimit: 1,
    },
  })),
  {
    name: "Revisar facturas",
    trigger: "gmail.received",
    contains: "factura",
    action: "task",
    template: "Revisar {titulo}",
    cooldownMinutes: 0,
    delayHours: 24,
  },
  {
    name: "Después de una reunión",
    trigger: "calendar.ended",
    contains: "",
    action: "notify",
    template: "¿Qué decisiones tomaste en {titulo}?",
    cooldownMinutes: 0,
    delayHours: 0,
  },
  {
    name: "Resolver fallos de CI",
    trigger: "github.ci_failed",
    contains: "",
    action: "commitment",
    template: "Revisar {titulo}",
    cooldownMinutes: 15,
    delayHours: 2,
  },
];
const category = {
  gmail: "Gmail",
  calendar: "Agenda",
  github: "GitHub",
  schedule: "Programados",
  briefing: "Resumen diario",
  task_due: "Pendientes",
  commitment: "Compromisos",
  automation: "Reglas",
  approval: "Aprobaciones",
  system: "Sistema",
  goal: "Objetivos",
  digest: "Resumen",
};
const origins = { manual: "Manual", chat: "Chat", rule: "Regla", gmail: "Gmail" };
const types = { promise: "Me comprometí", waiting: "Espero respuesta", reply: "Debo responder" };
const dateLabel = (date: string) =>
  new Date(date).toLocaleString("es-AR", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const localDate = (date: string | null) => {
  if (!date) return "";
  const d = new Date(date);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
type Run = (fn: () => Promise<unknown>) => Promise<void>;
type PaneProps = { state: ProactivityState; run: Run };

export function ProactivityPane({
  state,
  watched,
}: {
  state: ProactivityState;
  watched: WatchedTarget[];
}) {
  const [page, setPage] = useState("Reglas");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run: Run = async (fn) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  };
  const focus = (minutes: number) =>
    run(() =>
      api.setFocus({
        until: minutes ? new Date(Date.now() + minutes * 60_000).toISOString() : null,
      }),
    );
  const count = state.commitments.filter((c) => c.status !== "done").length;
  return (
    <section className="proactive" aria-label="Proactividad" aria-busy={busy}>
      <div className="pa-card pa-focus">
        <div className="pa-row">
          <strong>{state.focusReason || "Modo concentración"}</strong>
          <small>{state.deferred} en espera</small>
        </div>
        <p>
          {state.settings.until ? `Hasta ${dateLabel(state.settings.until)}. ` : ""}
          El agente sigue trabajando y agrupa los avisos.
        </p>
        <div className="pa-row">
          {state.settings.until ? (
            <button className="pa-primary" onClick={() => focus(0)}>
              Terminar temporizador
            </button>
          ) : (
            [25, 60, 120].map((m) => (
              <button key={m} onClick={() => focus(m)}>
                {m === 120 ? "2 h" : `${m} min`}
              </button>
            ))
          )}
          <button onClick={() => setPage("Avisos")}>Ajustar</button>
        </div>
      </div>
      <div className="pa-nav">
        {["Reglas", "Compromisos", "Avisos"].map((p) => (
          <button
            key={p}
            aria-pressed={page === p}
            onClick={() => {
              setPage(p);
              setError("");
            }}
          >
            {p}
            {p === "Compromisos" && count > 0 ? ` · ${count}` : ""}
          </button>
        ))}
      </div>
      {error && (
        <div className="pa-error" role="alert">
          {error}
        </div>
      )}
      {page === "Reglas" && <Rules state={state} run={run} watched={watched} />}
      {page === "Compromisos" && <Commitments state={state} run={run} />}
      {page === "Avisos" && <Alerts state={state} run={run} />}
    </section>
  );
}

type Draft = RuleDraft & { id?: string; enabled?: boolean };

function Rules({ state, run, watched }: PaneProps & { watched: WatchedTarget[] }) {
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sample, setSample] = useState("");
  const [preview, setPreview] = useState("");
  const edit = (rule: Draft | null) => {
    setDraft(rule);
    setPreview("");
    setSample("");
  };
  const patch = (fields: Partial<Draft>) => {
    if (!draft) return;
    const next = { ...draft, ...fields };
    if (fields.trigger || fields.action) {
      if (next.trigger === "github.ready_to_merge" && next.action === "mission")
        next.action = "notify";
      if (next.action === "mission") {
        const git = next.trigger.startsWith("github.");
        next.mission = { autoStart: false, criteria: "", repairLimit: 0 };
        next.exactMatch = git ? "repo" : undefined;
        next.contains = "";
      } else {
        if (draft.action === "mission") {
          next.contains = "";
          next.exactMatch = undefined;
        }
        delete next.mission;
      }
    }
    setDraft(next);
    setPreview("");
  };
  const spec = draft?.mission;
  const code = !!spec && draft!.trigger.startsWith("github.");
  const local = watched.filter((w) => w.localPath);
  const save = (enabled: boolean) =>
    run(async () => {
      if (!draft) return;
      await api.saveRule({ ...draft, enabled });
      edit(null);
    });
  if (draft)
    return (
      <div className="pa-card">
        <div className="pa-row">
          <strong>{draft.id ? "Editar regla" : "Nueva regla"}</strong>
          <button onClick={() => edit(null)}>Cancelar</button>
        </div>
        <label>
          Nombre
          <input
            maxLength={100}
            value={draft.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
        <label>
          Cuando
          <select
            value={draft.trigger}
            onChange={(e) => {
              const trigger = e.target.value as Trigger;
              patch({
                trigger,
                exactMatch: undefined,
                ...(trigger.endsWith(".due") ? { action: "notify" } : {}),
              });
            }}
          >
            {Object.entries(TRIGGERS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        {code && spec ? (
          <label>
            Repositorio vigilado
            <select
              value={spec.watchId ?? ""}
              onChange={(e) => {
                const w = local.find((w) => w.id === e.target.value);
                patch({
                  contains: w?.repo ?? "",
                  exactMatch: "repo",
                  mission: { ...spec, watchId: w?.id },
                });
              }}
            >
              <option value="">Elegí un clon local</option>
              {local.map((w) => (
                <option value={w.id} key={w.id}>
                  {w.repo} · {w.prNumber ? "PR #" + w.prNumber : "Último PR abierto"}
                </option>
              ))}
            </select>
            {!local.length && <small>Agregá un repositorio con su ruta local en Configuración → Contexto.</small>}
          </label>
        ) : (
          <label>
            {draft.exactMatch === "sender"
              ? "Remitente exacto"
              : draft.exactMatch === "repo"
                ? "Repositorio exacto"
                : "Si contiene"}
            <input
              value={draft.contains}
              placeholder="Cualquier texto"
              maxLength={120}
              onChange={(e) => patch({ contains: e.target.value })}
            />
          </label>
        )}
        <label>
          Acción
          <select
            value={draft.action}
            onChange={(e) => {
              const action = e.target.value as RuleDraft["action"];
              patch({ action, delayHours: action === "commitment" ? draft.delayHours || 24 : 0 });
            }}
          >
            {Object.entries(RULE_ACTIONS).map(([k, v]) => (
              <option
                disabled={
                  (draft.trigger.endsWith(".due") && k !== "notify") ||
                  (draft.trigger === "github.ready_to_merge" && k === "mission")
                }
                key={k}
                value={k}
              >
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          {spec ? "Objetivo de la misión" : "Texto"}
          <input
            maxLength={240}
            value={draft.template}
            onChange={(e) => patch({ template: e.target.value })}
          />
        </label>
        <small>
          Usá {"{titulo}"} y {"{detalle}"} para incluir datos del evento.
        </small>
        {spec && (
          <>
            <label>
              Criterio de éxito
              <textarea
                rows={3}
                placeholder="Qué tiene que comprobar Koda"
                maxLength={600}
                value={spec.criteria}
                onChange={(e) => patch({ mission: { ...spec, criteria: e.target.value } })}
              />
            </label>
            <label>
              Al recibir un evento
              <select
                value={spec.autoStart ? "start" : "draft"}
                onChange={(e) => {
                  const autoStart = e.target.value === "start";
                  patch({
                    mission: { ...spec, autoStart },
                    ...(draft.trigger === "gmail.received"
                      ? { exactMatch: autoStart ? "sender" : undefined, contains: "" }
                      : {}),
                  });
                }}
              >
                <option value="draft">Dejar un borrador para revisar</option>
                <option value="start">Iniciar automáticamente</option>
              </select>
            </label>
            {code ? (
              <>
                <label>
                  Autocorrecciones si fallan las pruebas
                  <select
                    value={spec.repairLimit ?? 0}
                    onChange={(e) =>
                      patch({ mission: { ...spec, repairLimit: Number(e.target.value) } })
                    }
                  >
                    <option value="0">Desactivadas</option>
                    <option value="1">1 intento</option>
                    <option value="2">2 intentos</option>
                  </select>
                </label>
                <small>
                  Solo PR del mismo repositorio. Al iniciar, Koda ejecuta pruebas con los permisos
                  de tu PC. Siempre pide autorización para subir cambios.
                </small>
              </>
            ) : (
              <small>La misión prepara un análisis en modo de lectura. No envía respuestas.</small>
            )}
            {spec.autoStart && (
              <p className="pa-note">
                Esta regla puede consumir IA. Hasta tres inicios por hora. Los casos que requieran
                revisión quedan en Configuración → Vida → Misiones.
              </p>
            )}
          </>
        )}
        <div className="pa-row">
          <label>
            Intervalo mínimo (min)
            <input
              type="number"
              min={0}
              max={10080}
              value={draft.cooldownMinutes}
              onChange={(e) => patch({ cooldownMinutes: Number(e.target.value) })}
            />
          </label>
          {draft.action !== "notify" && !spec && (
            <label>
              Vence en (horas)
              <input
                type="number"
                min={draft.action === "commitment" ? 1 : 0}
                max={8760}
                value={draft.delayHours}
                onChange={(e) => patch({ delayHours: Number(e.target.value) })}
              />
            </label>
          )}
        </div>
        <label>
          Evento de prueba
          <input
            value={sample}
            placeholder={draft.contains || "Texto de ejemplo"}
            onChange={(e) => {
              setSample(e.target.value);
              setPreview("");
            }}
          />
        </label>
        <button
          onClick={() =>
            run(async () => {
              const result = await api.simulateRule(draft, sample || draft.contains || "Ejemplo");
              setPreview(
                result.matches
                  ? `${RULE_ACTIONS[draft.action]} · ${result.text}`
                  : "El filtro dejaría pasar este evento sin acción.",
              );
            })
          }
        >
          Simular sin ejecutar
        </button>
        {preview && <output>{preview}</output>}
        <div className="pa-row">
          <button onClick={() => save(false)}>Guardar pausada</button>
          <button className="pa-primary" onClick={() => save(true)}>
            {spec?.autoStart ? "Autorizar inicio automático" : "Guardar y activar"}
          </button>
        </div>
      </div>
    );
  return (
    <>
      <div className="pa-row">
        <strong>Oportunidades · {state.opportunities?.length ?? 0}</strong>
        <button
          onClick={() =>
            run(async () => {
              await api.scanOpportunities();
              setNotice("Se revisaron los últimos 45 días de actividad local.");
            })
          }
        >
          Buscar patrones
        </button>
      </div>
      {notice && <output role="status">{notice}</output>}
      {state.opportunities?.map((item) => (
        <article className="pa-card" key={item.id}>
          <strong>{item.title}</strong>
          <p>
            {item.reason}{" "}
            {item.dates.map((d) => new Date(d).toLocaleDateString("es-AR")).join(" · ")}
          </p>
          <p>
            {item.proposal.kind === "inbox"
              ? `${item.proposal.cadence} · Crear en el Inbox`
              : `${TRIGGERS[item.proposal.draft.trigger]} · ${item.proposal.draft.contains} · Crear pendiente con plazo de 24 h`}
          </p>
          <div className="pa-row">
            <button
              className="pa-primary"
              onClick={() =>
                run(async () => {
                  await api.decideOpportunity(item.id, "draft");
                  setNotice(
                    item.proposal.kind === "rule"
                      ? "Regla pausada. Podés editarla y probarla abajo."
                      : "Programación pausada. Podés activarla desde Configuración → Vida.",
                  );
                })
              }
            >
              Crear borrador
            </button>
            <button
              onClick={() =>
                run(async () => {
                  await api.decideOpportunity(item.id, "dismiss");
                  setNotice("Patrón descartado. No volveré a sugerirlo.");
                })
              }
            >
              Descartar
            </button>
          </div>
        </article>
      ))}
      <div className="pa-row">
        <strong>Automatizaciones</strong>
        <button
          className="pa-primary"
          onClick={() =>
            edit({
              name: "",
              trigger: "gmail.received",
              action: "task",
              cooldownMinutes: 0,
              contains: "",
              template: "{titulo}",
              delayHours: 0,
            })
          }
        >
          + Nueva regla
        </button>
      </div>
      {state.rules.map((r: AutomationRule) => (
        <div className="pa-card" key={r.id}>
          <div className="pa-row">
            <strong>{r.name}</strong>
            <small className={r.enabled ? "pa-ok" : ""}>{r.enabled ? "Activa" : "Pausada"}</small>
          </div>
          <p>
            {TRIGGERS[r.trigger]}
            {r.contains && ` · “${r.contains}”`} → {RULE_ACTIONS[r.action]}
          </p>
          <span>{r.template}</span>
          {r.mission && (
            <small>
              {r.mission.autoStart ? "Inicio automático" : "Borrador para revisar"}
              {r.mission.watchId
                ? " · " + (r.mission.repairLimit ?? 0) + " autocorrecciones"
                : " · Solo lectura"}
            </small>
          )}
          {r.lastRunAt && <small>Última ejecución · {dateLabel(r.lastRunAt)}</small>}
          <div className="pa-row">
            <button
              onClick={() =>
                !r.enabled && r.mission?.autoStart
                  ? edit(r)
                  : run(() => api.saveRule({ ...r, enabled: !r.enabled }))
              }
            >
              {r.enabled ? "Pausar" : r.mission?.autoStart ? "Revisar y activar" : "Activar"}
            </button>
            <button onClick={() => edit(r)}>Editar y probar</button>
            <button
              onClick={() => {
                if (window.confirm(`¿Eliminar la regla “${r.name}”?`))
                  void run(() => api.removeRule(r.id));
              }}
            >
              Eliminar
            </button>
          </div>
        </div>
      ))}
      <div className="pa-card">
        <strong>Empezá con un ejemplo</strong>
        <p>Podés adaptar una regla o pedirle al agente por chat que prepare un borrador.</p>
        {presets.map((p) => (
          <button className="pa-preset" key={p.name} onClick={() => edit(p)}>
            {p.name}
            <small>
              {TRIGGERS[p.trigger]} → {RULE_ACTIONS[p.action]}
            </small>
          </button>
        ))}
      </div>
      <strong>Últimas ejecuciones</strong>
      {!state.runs.length && <p>El historial aparecerá cuando se cumpla una condición.</p>}
      {state.runs.map((r, i) => (
        <div className="pa-line" key={i}>
          <small>
            {dateLabel(r.at)} · {r.name} ·{" "}
            {{ ok: "Ejecutada", skipped: "Omitida", error: "Error" }[r.status]}
          </small>
          <p>{r.result}</p>
        </div>
      ))}
    </>
  );
}

function CommitmentRow({ item, run }: { item: Commitment; run: Run }) {
  const [date, setDate] = useState<string | null>(null);
  const proposed = item.status === "suggested";
  return (
    <div className="pa-card">
      <small>
        {origins[item.origin]} · {types[item.kind]}
        {proposed ? " · Sugerido" : ""}
      </small>
      <strong>{item.title}</strong>
      {item.evidence && <p>{item.evidence}</p>}
      {item.status === "done" ? (
        <>
          <small className="pa-ok">{item.resolution || "Completado"}</small>
          <button onClick={() => run(() => api.changeCommitment(item.id, "reopen"))}>
            Reabrir
          </button>
        </>
      ) : (
        <>
          {item.dueAt && (
            <small className={Date.parse(item.dueAt) < Date.now() ? "pa-overdue" : ""}>
              {proposed ? "Fecha sugerida" : "Vence"} · {dateLabel(item.dueAt)}
            </small>
          )}
          {date !== null && (
            <label>
              Fecha de seguimiento
              <input type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
          )}
          <div className="pa-row">
            {date === null ? (
              <>
                <button
                  className="pa-primary"
                  onClick={() =>
                    run(() => api.changeCommitment(item.id, proposed ? "start" : "done"))
                  }
                >
                  {proposed ? "Seguir" : "Hecho"}
                </button>
                <button onClick={() => setDate(localDate(item.dueAt))}>Elegir fecha</button>
                {proposed ? (
                  <button onClick={() => run(() => api.changeCommitment(item.id, "dismiss"))}>
                    Ignorar
                  </button>
                ) : (
                  <button
                    onClick={() => run(() => api.changeCommitment(item.id, "reschedule", "+1d"))}
                  >
                    En 24 h
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  disabled={!date}
                  onClick={() =>
                    run(async () => {
                      await api.changeCommitment(
                        item.id,
                        proposed ? "start" : "reschedule",
                        new Date(date).toISOString(),
                      );
                      setDate(null);
                    })
                  }
                >
                  {proposed ? "Seguir con esta fecha" : "Guardar"}
                </button>
                <button onClick={() => setDate(null)}>Cancelar</button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Commitments({ state, run }: PaneProps) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<"promise" | "waiting">("promise");
  const [date, setDate] = useState("");
  const [done, setDone] = useState(false);
  const visible = state.commitments.filter((c) => (c.status === "done") === done);
  return (
    <>
      <div className="pa-card">
        <strong>Nuevo compromiso</strong>
        <select
          aria-label="Tipo de compromiso"
          value={kind}
          onChange={(e) => setKind(e.target.value === "waiting" ? "waiting" : "promise")}
        >
          <option value="promise">Me comprometí a…</option>
          <option value="waiting">Espero respuesta de…</option>
        </select>
        <input
          aria-label="Compromiso"
          value={title}
          maxLength={200}
          placeholder="Entregar el informe"
          onChange={(e) => setTitle(e.target.value)}
        />
        <label>
          Recordar en {kind === "waiting" ? "3 días" : "24 h"} o el día que elijas
          <input type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <button
          className="pa-primary"
          disabled={!title.trim()}
          onClick={() =>
            run(async () => {
              await api.addCommitment(title, kind, date ? new Date(date).toISOString() : undefined);
              setTitle("");
              setDate("");
              setDone(false);
            })
          }
        >
          Iniciar seguimiento
        </button>
      </div>
      <label className="pa-check">
        <input
          type="checkbox"
          checked={state.settings.scanSent}
          onChange={(e) => run(() => api.setFocus({ scanSent: e.target.checked }))}
        />
        Buscar promesas en Enviados
      </label>
      <p>
        Gmail puede revisar hasta 12 enviados de los últimos 7 días por sincronización. Al seguir un
        correo se buscan respuestas en su hilo.
      </p>
      <div className="pa-row">
        <strong>
          {done ? "Completados" : "Para revisar"} · {visible.length}
        </strong>
        <button onClick={() => setDone(!done)}>{done ? "Ver abiertos" : "Ver completados"}</button>
      </div>
      {!visible.length && (
        <p>
          {done
            ? "Todavía no hay compromisos completados."
            : "Acá aparecen las promesas del chat y los correos que requieren respuesta."}
        </p>
      )}
      {visible.map((c) => (
        <CommitmentRow key={c.id} item={c} run={run} />
      ))}
    </>
  );
}

function Alerts({ state, run }: PaneProps) {
  const s = state.settings;
  const update = (patch: Partial<FocusSettings>) => run(() => api.setFocus(patch));
  const toggle = (key: "quietHours" | "meetings" | "allowUrgent" | "adaptive", label: string) => (
    <label className="pa-check">
      <input
        type="checkbox"
        checked={s[key]}
        onChange={(e) => update({ [key]: e.target.checked })}
      />
      {label}
    </label>
  );
  return (
    <>
      <div className="pa-card">
        <strong>Cuándo interrumpir</strong>
        {toggle("meetings", "Agrupar durante reuniones de Calendar")}
        {toggle("quietHours", "Usar horario de silencio diario")}
        <div className="pa-row">
          <label>
            Desde
            <input
              type="time"
              value={s.start}
              onChange={(e) => update({ start: e.target.value })}
            />
          </label>
          <label>
            Hasta
            <input type="time" value={s.end} onChange={(e) => update({ end: e.target.value })} />
          </label>
        </div>
        <small>Hora local de la PC. Podés cruzar la medianoche.</small>
        {toggle("allowUrgent", "Dejar pasar fallos de CI y tareas de prioridad alta")}
        {toggle("adaptive", "Aprender de mis respuestas")}
        <p>
          Tras dos avisos para más tarde de una categoría, se agrupa cada 30 min. Marcá uno como
          útil para volver a recibirlos al instante.
        </p>
        {state.grouped.length > 0 && (
          <small>Agrupados · {state.grouped.map((k) => category[k]).join(", ")}</small>
        )}
        <button onClick={() => run(() => api.setFocus({ reset: true }))}>
          Restablecer aprendizaje
        </button>
      </div>
      <strong>Avisos recientes</strong>
      {!state.recent.length && <p>Todavía no hay avisos para valorar.</p>}
      {state.recent.map((n) => (
        <div className="pa-line" key={n.id}>
          <small>
            {dateLabel(n.createdAt)} · {category[n.kind]}
          </small>
          <strong>{n.title}</strong>
          <p>{n.body}</p>
          {n.interaction &&
            n.kind !== "digest" &&
            (n.interaction.feedback ? (
              <small>{n.interaction.feedback === "later" ? "Para más tarde" : "Útil"}</small>
            ) : (
              <div className="pa-row">
                <button onClick={() => run(() => api.alertFeedback(n.id, "useful"))}>Útil</button>
                <button onClick={() => run(() => api.alertFeedback(n.id, "later"))}>
                  Prefería verlo después
                </button>
              </div>
            ))}
        </div>
      ))}
    </>
  );
}
