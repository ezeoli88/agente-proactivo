import { useState, useEffect, useRef, type ReactNode } from "react";
import type { ActivityReport, DayPlan, PlanBlock } from "@agente-proactivo/shared";
import { daemonApi } from "../lib/api";
import "./planning.css";

type Page = "day" | "report";
const duration = (n: number) =>
  n < 60 ? n + " min" : Math.floor(n / 60) + " h" + (n % 60 ? " " + (n % 60) + " min" : "");
const usd = (n: number) =>
  "USD " + n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const shortDate = (d: string) => d.slice(8) + "/" + d.slice(5, 7);
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : "No se pudo actualizar.");

export default function PlanningDialog({
  initial,
  close,
  complete,
  revision,
}: {
  initial: Page;
  close: () => void;
  complete: (id: string) => Promise<void>;
  revision: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState<Page>(initial);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    dialog.current?.scrollTo(0, 0);
  }, [page]);
  return (
    <dialog
      ref={dialog}
      className="kp"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-label="Planificación y rendimiento"
    >
      <header>
        <nav>
          {(["day", "report"] as const).map((p) => (
            <button key={p} aria-pressed={p === page} onClick={() => setPage(p)}>
              {p === "day" ? "Plan diario" : "Rendimiento"}
            </button>
          ))}
        </nav>
        <button className="kp-close" onClick={close} aria-label="Cerrar panel">
          ×
        </button>
      </header>
      {page === "day" ? <Planner complete={complete} revision={revision} /> : <Performance />}
    </dialog>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <small>{label}</small>
      <strong>{children}</strong>
    </div>
  );
}
function Planner({
  complete,
  revision,
}: {
  complete: (id: string) => Promise<void>;
  revision: string;
}) {
  const [offset, setOffset] = useState(0);
  const [plan, setPlan] = useState<DayPlan>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [edit, setEdit] = useState("");
  const [settings, setSettings] = useState(false);
  const sequence = useRef(0);
  async function load(patch?: Parameters<typeof daemonApi.dayPlan>[1]) {
    const call = ++sequence.current;
    setLoading(true);
    setError("");
    try {
      const value = await daemonApi.dayPlan(offset, patch);
      if (call === sequence.current) {
        setPlan(value);
        if (patch) {
          setSettings(false);
          setEdit("");
        }
      }
    } catch (e) {
      if (call === sequence.current) setError(errorMessage(e));
    } finally {
      if (call === sequence.current) setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, [offset, revision]);
  useEffect(() => {
    if (edit || settings) return;
    const id = setInterval(() => {
      if (!document.hidden) void load();
    }, 60000);
    return () => clearInterval(id);
  }, [offset, edit, settings]);
  function line(b: PlanBlock, skipped = false) {
    const meeting = b.kind === "meeting";
    const id = b.id;
    return (
      <section className="kp-block" data-kind={b.kind} key={b.kind + id}>
        <time>
          {b.start ?? "—"}
          <small>{b.end ?? duration(b.minutes)}</small>
        </time>
        <div>
          <strong>{b.title}</strong>
          <small>
            {b.note}
            {b.start ? " · " + duration(b.minutes) : ""}
          </small>
          {!meeting && plan && (
            <div className="kp-row">
              {skipped ? (
                <button onClick={() => void load({ day: plan.date, restore: id })}>
                  Volver a incluir
                </button>
              ) : edit === id ? (
                <form
                  className="kp-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const n = Number(new FormData(e.currentTarget).get("minutes"));
                    void load({
                      day: plan.date,
                      settings: {
                        ...plan.settings,
                        durations: { ...plan.settings.durations, [id]: n },
                      },
                    });
                  }}
                >
                  <input
                    type="number"
                    min={5}
                    max={480}
                    name="minutes"
                    aria-label="Duración en minutos"
                    required
                    defaultValue={b.minutes}
                  />
                  <button>Aplicar</button>
                  <button type="button" onClick={() => setEdit("")}>
                    Cancelar
                  </button>
                </form>
              ) : (
                <>
                  {b.kind === "task" && (
                    <button
                      onClick={async () => {
                        try {
                          await complete(id);
                          await load();
                        } catch (err) {
                          setError(errorMessage(err));
                        }
                      }}
                    >
                      Hecho
                    </button>
                  )}
                  <button onClick={() => setEdit(id)}>Duración</button>
                  <button onClick={() => void load({ day: plan.date, skip: id })}>
                    Omitir este día
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </section>
    );
  }
  const prefs = plan?.settings;
  return (
    <fieldset disabled={loading} aria-busy={loading}>
      <div className="kp-row">
        {[0, 1].map((day) => (
          <button
            key={day}
            aria-pressed={offset === day}
            onClick={() => {
              if (day === offset) return;
              setOffset(day);
              setPlan(undefined);
              setEdit("");
              setSettings(false);
            }}
          >
            {day ? "Mañana" : "Hoy"}
          </button>
        ))}
        <button className="kp-right" onClick={() => void load()}>
          Recalcular
        </button>
        <button onClick={() => setSettings(!settings)} aria-expanded={settings}>
          Horario
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {plan && prefs && (
        <>
          <small>
            {shortDate(plan.date)} · {prefs.start} – {prefs.end} · {plan.zone}
          </small>
          {settings && (
            <form
              className="kp-card"
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                void load({
                  day: plan.date,
                  settings: {
                    ...prefs,
                    start: String(data.get("start")),
                    end: String(data.get("end")),
                    taskMinutes: Number(data.get("taskMinutes")),
                    goalMinutes: Number(data.get("goalMinutes")),
                    breakMinutes: Number(data.get("breakMinutes")),
                  },
                });
              }}
            >
              <div className="kp-inputs">
                <label>
                  Desde
                  <input type="time" name="start" defaultValue={prefs.start} required />
                </label>
                <label>
                  Hasta
                  <input type="time" name="end" defaultValue={prefs.end} required />
                </label>
                <label>
                  Pendiente · min
                  <input
                    type="number"
                    min={5}
                    max={480}
                    name="taskMinutes"
                    defaultValue={prefs.taskMinutes}
                    required
                  />
                </label>
                <label>
                  Objetivo · min
                  <input
                    type="number"
                    min={5}
                    max={480}
                    name="goalMinutes"
                    defaultValue={prefs.goalMinutes}
                    required
                  />
                </label>
                <label>
                  Pausa · min
                  <input
                    type="number"
                    min={0}
                    max={60}
                    name="breakMinutes"
                    defaultValue={prefs.breakMinutes}
                    required
                  />
                </label>
              </div>
              <button className="kp-primary">Guardar horario</button>
            </form>
          )}
          <div className="kp-stats">
            <Stat label="Trabajo">{duration(plan.focusMinutes)}</Stat>
            <Stat label="Reuniones">{duration(plan.meetingMinutes)}</Stat>
            <Stat label="Libre">{duration(plan.freeMinutes)}</Stat>
          </div>
          <small>
            {plan.syncedAt
              ? "Agenda sincronizada el " +
                new Date(plan.syncedAt).toLocaleString("es-AR", { timeZone: plan.zone }) +
                "."
              : "Sin agenda sincronizada. El plan usa solo tus pendientes y objetivos."}{" "}
            No se modifica Calendar.
          </small>
          {plan.allDay.map((title, i) => (
            <small key={i}>Todo el día · {title}</small>
          ))}
          <div>
            {plan.blocks.length ? (
              plan.blocks.map((b) => line(b))
            ) : (
              <p>
                {plan.overflow.length
                  ? "No hay un hueco suficiente en este horario."
                  : "No hay actividades en este horario."}
              </p>
            )}
          </div>
          {!!plan.overflow.length && (
            <details open>
              <summary>Sin hueco · {plan.overflow.length}</summary>
              {plan.overflow.map((b) => line(b))}
            </details>
          )}
          {!!plan.skipped.length && (
            <details>
              <summary>Omitidos · {plan.skipped.length}</summary>
              {plan.skipped.map((b) => line(b, true))}
            </details>
          )}
        </>
      )}
    </fieldset>
  );
}

function Performance() {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<ActivityReport>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  async function load(period: number, settings?: ActivityReport["settings"]) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const r = await daemonApi.performance(period, settings);
      setData(r);
      setDays(r.days);
      setSelected(r.daily.at(-1)?.date ?? "");
      if (settings) setNotice("Preferencias guardadas.");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load(7);
  }, []);
  const total = (field: "usd" | "success" | "failed" | "priced" | "stopped") =>
    data?.models.reduce((v, r) => v + r[field], 0) ?? 0;
  const max = Math.max(1, ...(data?.daily.map((d) => d.success + d.failed) ?? []));
  const row = data?.daily.find((d) => d.date === selected);
  const runs = total("success") + total("failed") + total("stopped");
  return (
    <fieldset disabled={busy} aria-busy={busy}>
      <div className="kp-row">
        {[1, 7, 30].map((n) => (
          <button key={n} aria-pressed={days === n} onClick={() => void load(n)}>
            {n === 1 ? "Hoy" : n + " días"}
          </button>
        ))}
        <button className="kp-right" onClick={() => void load(days)}>
          Actualizar
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <div className="kp-stats">
            <Stat label="Coste registrado">
              {total("priced") ? usd(total("usd")) : "Sin datos"}
            </Stat>
            <Stat label="Misiones listas">{data.missions}</Stat>
            <Stat label="Tareas hechas">{data.tasks}</Stat>
          </div>
          <section className="kp-card">
            <strong>Ejecuciones de modelos</strong>
            <small>
              {total("success")} correctas · {total("failed")} fallidas · {total("stopped")}{" "}
              interrumpidas
            </small>
            <div className="kp-graph" aria-label="Ejecuciones por día">
              {data.daily.map((d) => (
                <button
                  key={d.date}
                  aria-pressed={d.date === selected}
                  aria-label={
                    shortDate(d.date) + " · " + d.success + " correctas y " + d.failed + " fallidas"
                  }
                  onClick={() => setSelected(d.date)}
                >
                  <i style={{ height: (d.failed / max) * 100 + "%" }} />
                  <i style={{ height: (d.success / max) * 100 + "%" }} />
                </button>
              ))}
            </div>
            {row && (
              <small role="status">
                {shortDate(row.date)} · {row.success} correctas · {row.failed} fallidas ·{" "}
                {usd(row.usd)} registrado
              </small>
            )}
            <small>
              Hay coste informado para {total("priced")} de {runs} ejecuciones. Los datos faltantes
              quedan fuera del total.
            </small>
            <strong>Presupuesto de hoy</strong>
            {data.dailyLimit > 0 && <progress value={data.todayCost} max={data.dailyLimit} />}
            <small>
              {usd(data.todayCost)} registrados ·{" "}
              {data.dailyLimit ? usd(data.dailyLimit) + " de límite" : "Sin límite diario"} ·{" "}
              {data.zone}
            </small>
          </section>
          <div className="kp-stats">
            <Stat label="Verificaciones">{data.verified}</Stat>
            <Stat label="Entregas publicadas">{data.published}</Stat>
            <Stat label="Autocorrecciones">{data.repairs}</Stat>
          </div>
          <small>
            {data.automations} automatizaciones ejecutadas ·{" "}
            {data.settings.savedMinutesPerMission
              ? duration(data.estimatedMinutes) + " de ahorro estimado según tu referencia"
              : "Ahorro de tiempo sin estimar"}
          </small>
          <section className="kp-card">
            <strong>Resultados por modelo</strong>
            {!data.models.length && <small>Aún no hay ejecuciones para este período.</small>}
            {data.models.map((m) => (
              <div className="kp-model" key={m.provider + "/" + m.model}>
                <div className="kp-row">
                  <strong>
                    {m.provider} · {m.model}
                  </strong>
                  <span className="kp-right">{m.priced ? usd(m.usd) : "Sin coste informado"}</span>
                </div>
                <small>
                  {m.success} de {m.success + m.failed} correctas · {m.stopped} interrumpidas ·{" "}
                  {Math.round(m.ms / 1000)} s · {m.tokens.toLocaleString("es-AR")} tokens
                  registrados
                </small>
              </div>
            ))}
          </section>
          <form
            className="kp-card"
            key={data.until}
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              void load(days, {
                adaptive: fd.has("adaptive"),
                savedMinutesPerMission: Number(fd.get("saved")),
              });
            }}
          >
            <label className="kp-row">
              <input name="adaptive" type="checkbox" defaultChecked={data.settings.adaptive} />
              Selección adaptativa de modelos
            </label>
            <small>
              Para nuevas misiones e hilos delegados. Ajusta el modelo y el esfuerzo dentro de cada
              proveedor según la complejidad, las últimas ejecuciones y el presupuesto.
            </small>
            <label>
              Ahorro estimado por misión · minutos
              <input
                type="number"
                name="saved"
                min="0"
                max="1440"
                required
                defaultValue={data.settings.savedMinutesPerMission}
              />
            </label>
            <small>
              Usá 0 para desactivar la estimación. Cada secuencia cuenta como una sola misión.
            </small>
            <button className="kp-primary">Guardar preferencias</button>
            {notice && <small role="status">{notice}</small>}
          </form>
        </>
      )}
    </fieldset>
  );
}
