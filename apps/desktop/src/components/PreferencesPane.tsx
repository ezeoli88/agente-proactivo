import { useEffect, useRef, useState } from "react";
import {
  LIFE_DOMAINS,
  evidenceNeeded,
  preferenceLabel,
  preferenceOptions,
  preferenceValue,
  styleLabels,
  type PreferenceAction,
  type PreferenceItem,
  type PreferenceKey,
  type PreferenceState,
} from "@agente-proactivo/shared";
import { daemonApi } from "../lib/api";
import "./planning.css";
import "./preferences.css";

const keys: PreferenceKey[] = [
  ...(Object.keys(styleLabels) as PreferenceKey[]),
  ...LIFE_DOMAINS.map((d) => `priority.${d}` as const),
  ...LIFE_DOMAINS.map((d) => `duration.${d}` as const),
];
const origins = {
  manual: "Fijada por vos",
  chat: "Pedido explícito en el chat",
  correction: "Correcciones en el chat",
  priority: "Elecciones de prioridad",
  duration: "Ajustes del plan diario",
};
const groups = { suggested: "Para revisar", active: "En uso", observing: "En observación" };

function evidence(item: PreferenceItem) {
  const { source, count, status } = item;
  const date = new Date(item.updatedAt).toLocaleDateString("es-AR", {
    day: "numeric",
    month: "short",
  });
  const progress =
    source === "manual" || source === "chat"
      ? ""
      : status === "observing"
        ? ` · ${count} de ${evidenceNeeded(source)}`
        : ` · ${count} coincidencias`;
  return `${origins[source]}${progress} · ${date}`;
}

export default function PreferencesPane({ state }: { state: PreferenceState }) {
  const [open, setOpen] = useState(false);
  const pending = state.items.filter((i) => i.status === "suggested").length;
  const active = state.items.filter((i) => i.status === "active").length;
  return (
    <>
      <div className="soft-surface pref-launch">
        <div>
          <strong>Preferencias</strong>
          <small>
            {state.enabled ? "Aprendiendo" : "Aprendizaje desactivado"} · {active} en uso
          </small>
        </div>
        <button
          type="button"
          className="btn-outline"
          onClick={() => setOpen(true)}
          aria-label="Abrir preferencias"
        >
          {pending ? `Revisar (${pending})` : "Configurar"}
        </button>
      </div>
      {open && <PreferencesDialog state={state} close={() => setOpen(false)} />}
    </>
  );
}

function PreferencesDialog({ state, close }: { state: PreferenceState; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState<PreferenceKey | null>(null);
  const [clear, setClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { enabled, items, revision } = state;
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    setClear(false);
    setEditing(null);
  }, [revision]);
  async function send(action: PreferenceAction) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await daemonApi.changePreference(revision, action);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }
  const unused = keys.filter((k) => !items.some((i) => i.key === k));
  const previous = items.find((i) => i.key === editing);
  const options = editing && preferenceOptions(editing);
  return (
    <dialog
      className="kp pref"
      aria-label="Preferencias"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <strong>Preferencias</strong>
        <button className="kp-close" aria-label="Cerrar preferencias" onClick={close}>
          ×
        </button>
      </header>
      <fieldset disabled={busy}>
        <div className="pref-top">
          <div className="kp-row">
            <strong>Aprendizaje {enabled ? "activo" : "desactivado"}</strong>
            <button
              className="kp-right"
              aria-pressed={enabled}
              onClick={() => void send({ action: "learning", enabled: !enabled })}
            >
              {enabled ? "Pausar aprendizaje" : "Activar aprendizaje"}
            </button>
          </div>
          <small>
            Un pedido como «Prefiero respuestas breves» se aplica al instante con el aprendizaje
            activo. Dos correcciones iguales o tres pendientes distintos con la misma prioridad o
            duración generan una sugerencia.
          </small>
          <small>
            Solo se observan interacciones nuevas. Al pausar, se conservan y se usan las
            preferencias activas.
          </small>
        </div>
        {error && <div role="alert">{error}</div>}
        {!editing && unused.length > 0 && (
          <button
            className="pref-add"
            onClick={() => {
              setClear(false);
              setEditing(unused[0]);
            }}
          >
            + Fijar preferencia
          </button>
        )}
        {editing && (
          <form
            key={editing}
            className="kp-card pref-editor"
            onSubmit={(e) => {
              e.preventDefault();
              void send({
                action: "set",
                key: editing,
                value: String(new FormData(e.currentTarget).get("value")),
              });
            }}
          >
            {previous ? (
              <strong>Editar · {preferenceLabel(editing)}</strong>
            ) : (
              <label>
                Preferencia
                <select
                  value={editing}
                  onChange={(e) => setEditing(e.target.value as PreferenceKey)}
                >
                  {unused.map((k) => (
                    <option key={k} value={k}>
                      {preferenceLabel(k)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {options ? (
              <label>
                Valor
                <select name="value" defaultValue={previous?.value}>
                  {Object.entries(options).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label>
                Minutos por pendiente
                <input
                  name="value"
                  type="number"
                  required
                  min={5}
                  max={480}
                  defaultValue={previous?.value ?? 30}
                />
              </label>
            )}
            <small>Una preferencia fijada se mantiene hasta que la edites o la olvides.</small>
            <div className="kp-row">
              <button className="kp-primary" type="submit">
                Guardar
              </button>
              <button type="button" onClick={() => setEditing(null)}>
                Cancelar
              </button>
            </div>
          </form>
        )}
        {!items.length && !editing && (
          <small>
            Todavía no hay preferencias. Podés fijar el estilo de las respuestas o elegir valores
            por área para tus pendientes.
          </small>
        )}
        {Object.entries(groups).map(([status, title]) => {
          const list = items.filter((i) => i.status === status);
          return (
            list.length > 0 && (
              <section key={status}>
                <h3>
                  {title} · {list.length}
                </h3>
                {list.map((item) => (
                  <div className="pref-entry kp-row" key={item.key}>
                    <div>
                      <small>{preferenceLabel(item.key)}</small>
                      <strong>{preferenceValue(item.key, item.value)}</strong>
                      <small>{evidence(item)}</small>
                    </div>
                    <div className="kp-row">
                      {status === "suggested" && (
                        <button
                          className="kp-primary"
                          onClick={() => void send({ action: "confirm", key: item.key })}
                        >
                          Aplicar
                        </button>
                      )}
                      <button
                        onClick={() => {
                          setClear(false);
                          setEditing(item.key);
                          dialog.current?.scrollTo(0, 0);
                        }}
                      >
                        Editar
                      </button>
                      <button onClick={() => void send({ action: "forget", key: item.key })}>
                        {status === "active" ? "Olvidar" : "Descartar"}
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            )
          );
        })}
        <small>
          El perfil local guarda opciones y conteos. Usa identificadores de pendientes para evitar
          duplicados. El historial del chat y la memoria escrita se gestionan aparte.
        </small>
        {items.length > 0 &&
          (clear ? (
            <div className="kp-card" role="group" aria-label="Confirmar borrado">
              <strong>¿Borrar las preferencias y desactivar el aprendizaje?</strong>
              <div className="kp-row">
                <button onClick={() => void send({ action: "clear" })}>
                  Sí, borrar todo el perfil
                </button>
                <button onClick={() => setClear(false)}>Cancelar</button>
              </div>
            </div>
          ) : (
            <button
              className="pref-reset"
              onClick={() => {
                setEditing(null);
                setClear(true);
              }}
            >
              Borrar preferencias
            </button>
          ))}
      </fieldset>
    </dialog>
  );
}
