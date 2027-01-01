import { useEffect, useRef, useState } from "react";
import {
  MAX_STAGES,
  MAX_REPAIRS,
  PHASE_LABELS,
  PROVIDER_LIST,
  effortLabel,
  getProviderCatalog,
  normalizeEffortForModel,
  type AgentGoal,
  type AgentThread,
  type EffortLevel,
  type Mission,
  type MissionAction,
  type MissionInput,
  type MissionModel,
  type MissionOptions,
  type SequenceInput,
  type MissionTeam,
  type ModelCatalogMap,
  type ProviderId,
  type StageInput,
  type WatchedTarget,
  type VerifiedSolution,
} from "@agente-proactivo/shared";
import { daemonApi } from "../lib/api";
import "./missions.css";
import { checkHelp, DeliveryPanel, deliveryLabels } from "./DeliveryPanel";

function SolutionsPanel({ m }: { m: Mission }) {
  const [items, setItems] = useState<VerifiedSolution[]>([]);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [confirmId, setConfirmId] = useState("");
  useEffect(() => {
    if (!open) return;
    let live = true;
    setError("");
    daemonApi
      .solutions(m.id)
      .then((list) => {
        if (live) setItems(list);
      })
      .catch(() => {
        if (live) setError("No se pudo leer la memoria.");
      });
    return () => {
      live = false;
    };
  }, [m.id, m.delivery?.status, open]);
  return (
    <details className="ms-memory" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        Memoria de soluciones
        {m.appliedSolutions?.length ? " · " + m.appliedSolutions.length + " consultadas" : ""}
      </summary>
      <p>Koda usa correcciones verificadas de {m.repo} cuando encuentra fallos similares.</p>
      {error && (
        <span role="alert" className="ms-minus">
          {error}
        </span>
      )}
      {!items.length && !error && <small>Todavía no se guardaron soluciones.</small>}
      {items.map((item) => (
        <article key={item.id} className="ms-solution">
          <small>
            {new Date(item.verifiedAt).toLocaleDateString("es-AR")} · {item.command}
            {m.appliedSolutions?.includes(item.id) && " · Consultada en esta misión"}
          </small>
          <strong>{item.diagnosis}</strong>
          <p>{item.solution}</p>
          {confirmId === item.id ? (
            <div className="ms-line">
              <button className="btn-outline" onClick={() => setConfirmId("")}>
                Cancelar
              </button>
              <button
                className="btn-outline"
                onClick={async () => {
                  try {
                    await daemonApi.forgetSolution(m.id, item.id);
                    setItems((items) => items.filter((s) => s.id !== item.id));
                    setConfirmId("");
                  } catch {
                    setError("No se pudo eliminar la solución.");
                  }
                }}
              >
                Confirmar olvido
              </button>
            </div>
          ) : (
            <button className="btn-ghost" onClick={() => setConfirmId(item.id)}>
              Olvidar
            </button>
          )}
        </article>
      ))}
    </details>
  );
}

export interface MissionEntry {
  id?: string;
  source?: AgentThread;
  goal?: AgentGoal;
}
interface Props {
  entry: MissionEntry;
  missions: Mission[];
  goals: AgentGoal[];
  watched: WatchedTarget[];
  models: ModelCatalogMap;
  available: Record<string, boolean>;
  threads: AgentThread[];
  onUpdate: (mission: Mission) => void;
  onClose: () => void;
  onThread: (id: string) => void;
}
const labels = {
  verification: "Verificación",
  draft: "Borrador",
  running: "En curso",
  paused: "En pausa",
  blocked: "Bloqueada",
  done: "Completada",
  cancelled: "Cancelada",
};
const verdicts = {
  pass: "Aprobado",
  changes: "Cambios pedidos",
  blocked: "Bloqueo",
  error: "Error",
  cancelled: "Detenido",
};
const roles = ["execute", "review", "validate"] as const;
const progress = (m: Mission) => m.stages.filter((s) => s.done).length;
const localRepo = (g: AgentGoal | undefined, watched: WatchedTarget[]) =>
  watched.find((w) => w.localPath && w.repo === g?.repo)?.id ?? "";
function pick(provider: ProviderId, models: ModelCatalogMap): MissionModel {
  const cat = getProviderCatalog(provider, models);
  const opt = cat.models.find((model) => model.id === cat.defaultModel) ?? cat.models[0];
  return { provider, model: opt.id, effort: normalizeEffortForModel("high", opt) };
}

function TeamEditor({
  team,
  models,
  available,
  setTeam,
  lockWorker,
  lockReviewer,
}: Pick<Props, "models" | "available"> & {
  team: MissionTeam;
  setTeam: (t: MissionTeam) => void;
  lockWorker: boolean;
  lockReviewer?: boolean;
}) {
  return (
    <div className="ms-team">
      {roles.map((role) => {
        const current = team[role];
        const catalog = getProviderCatalog(current.provider, models);
        const model = catalog.models.find((m) => m.id === current.model);
        const title = PHASE_LABELS[role];
        const locked = (role === "execute" && lockWorker) || (role === "review" && lockReviewer);
        return (
          <div key={role}>
            <span>{title}</span>
            {locked ? (
              <span className="ms-original">
                {current.provider} · {current.model}
              </span>
            ) : (
              <>
                <select
                  aria-label={title + " · proveedor"}
                  value={current.provider}
                  onChange={(e) => {
                    const provider = e.target.value as ProviderId;
                    const next = { ...team, [role]: pick(provider, models) };
                    if (role === "execute" && provider === team.review.provider)
                      next.review = pick(provider === "claude" ? "codex" : "claude", models);
                    if (next.review.provider === next.validate.provider)
                      next.validate = pick(
                        next.review.provider === "codex" ? "claude" : "codex",
                        models,
                      );
                    setTeam(next);
                  }}
                >
                  {PROVIDER_LIST.filter(
                    (p) =>
                      (role === "execute" || p.id !== "opencode") &&
                      (role !== "review" || p.id !== team.execute.provider) &&
                      (role !== "validate" || p.id !== team.review.provider),
                  ).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                      {available[p.id] === false ? " · sin CLI" : ""}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={title + " · modelo"}
                  value={current.model}
                  onChange={(e) => {
                    const opt = catalog.models.find((m) => m.id === e.target.value);
                    setTeam({
                      ...team,
                      [role]: {
                        ...current,
                        model: e.target.value,
                        effort: normalizeEffortForModel(current.effort, opt),
                      },
                    });
                  }}
                >
                  {catalog.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
                {!!model?.supportedEfforts.length && (
                  <select
                    aria-label={title + " · esfuerzo"}
                    value={current.effort}
                    onChange={(e) =>
                      setTeam({
                        ...team,
                        [role]: { ...current, effort: e.target.value as EffortLevel },
                      })
                    }
                  >
                    {model.supportedEfforts.map((n) => (
                      <option key={n} value={n}>
                        {effortLabel(n)}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}
          </div>
        );
      })}
      <small>
        Una sesión por rol. Si la revisión o la validación piden cambios, el ejecutor puede corregir
        hasta {MAX_REPAIRS} veces por etapa. Una revisión de un hilo terminado solo informa los
        hallazgos.
      </small>
    </div>
  );
}

function Workspace({
  watchId,
  watched,
  onChange,
}: {
  watchId: string;
  watched: WatchedTarget[];
  onChange: (id: string) => void;
}) {
  return (
    <label>
      Espacio de trabajo
      <select value={watchId} onChange={(e) => onChange(e.target.value)}>
        <option value="">Carpeta independiente</option>
        {watched
          .filter((w) => w.localPath)
          .map((w) => (
            <option value={w.id} key={w.id}>
              {w.repo}
              {w.prNumber ? ` · PR #${w.prNumber}` : ""} · {w.localPath}
            </option>
          ))}
      </select>
      <small>
        {watchId
          ? "Se creará una rama aislada desde HEAD, sin publicar los cambios."
          : "Para trabajar con código, elegí un repositorio vigilado con ruta local."}
      </small>
    </label>
  );
}

function StageEditor({
  stages,
  change,
}: {
  stages: StageInput[];
  change: (value: StageInput[]) => void;
}) {
  function update(i: number, patch: Partial<StageInput>) {
    change(stages.map((row, n) => (i === n ? { ...row, ...patch } : row)));
  }
  return (
    <div className="ms-editor">
      {stages.map((s, i) => (
        <div key={i} className="ms-stage-editor">
          <div className="ms-line">
            <strong>Etapa {i + 1}</strong>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                change(
                  stages
                    .filter((_, n) => i !== n)
                    .map((step) => ({
                      ...step,
                      dependsOn: step.dependsOn
                        ?.filter((n) => n !== i + 1)
                        .map((n) => (n > i + 1 ? n - 1 : n)),
                    })),
                );
              }}
            >
              Quitar
            </button>
          </div>
          <input
            required
            maxLength={350}
            placeholder="Qué debe hacer el agente"
            aria-label={`Etapa ${i + 1}`}
            value={s.title}
            onChange={(e) => update(i, { title: e.target.value })}
          />
          <input
            required
            maxLength={600}
            placeholder="Cómo comprobar el resultado"
            aria-label={`Criterio de etapa ${i + 1}`}
            value={s.criteria}
            onChange={(e) => update(i, { criteria: e.target.value })}
          />
          {i > 0 && (
            <div className="ms-deps">
              <span>Depende de</span>
              {stages.slice(0, i).map((prev, n) => (
                <label key={n} title={prev.title}>
                  <input
                    type="checkbox"
                    checked={s.dependsOn?.includes(n + 1) ?? false}
                    onChange={(e) => {
                      const deps = s.dependsOn ?? [];
                      update(i, {
                        dependsOn: e.target.checked
                          ? [...deps, n + 1]
                          : deps.filter((d) => d !== n + 1),
                      });
                    }}
                  />
                  {n + 1}
                </label>
              ))}
            </div>
          )}
        </div>
      ))}
      {stages.length < MAX_STAGES && (
        <button
          className="btn-outline"
          type="button"
          onClick={() =>
            change([
              ...stages,
              { title: "", criteria: "", dependsOn: stages.length ? [stages.length] : [] },
            ])
          }
        >
          + Agregar etapa
        </button>
      )}
    </div>
  );
}

type Create = (data: MissionInput, start: boolean) => Promise<void>;
type Coordinate = (data: SequenceInput) => Promise<void>;
function NewMission({
  entry,
  goals,
  watched,
  models,
  available,
  create,
  coordinate,
}: Props & { create: Create; coordinate: Coordinate }) {
  const { source, goal } = entry;
  const [selected, setSelected] = useState(goal?.id ?? "");
  const [title, setTitle] = useState(
    (source ? `Revisión · ${source.title}` : (goal?.title ?? "")).slice(0, 160),
  );
  const [objective, setObjective] = useState(
    source
      ? `Revisar la última entrega del hilo «${source.title}».`
      : goal?.description || goal?.title || "",
  );
  const [criteria, setCriteria] = useState(
    source
      ? "Verificar el pedido original y documentar errores o riesgos con evidencia."
      : (goal?.successCriteria ?? ""),
  );
  const [watchId, setWatchId] = useState(localRepo(goal, watched));
  const [multi, setMulti] = useState(false);
  const [repos, setRepos] = useState<SequenceInput["repositories"]>([
    { watchId, assignment: "" },
    { watchId: "", assignment: "" },
  ]);
  const [mode, setMode] = useState("default");
  const adaptive = mode === "default" ? undefined : mode === "adaptive";
  const local = watched.filter((w) => w.localPath);
  const [stages, setStages] = useState<StageInput[]>([]);
  const [team, setTeam] = useState<MissionTeam>(() => {
    const execute = source
      ? { provider: source.provider, model: source.model, effort: source.effort }
      : pick("codex", models);
    const review = pick(execute.provider === "claude" ? "codex" : "claude", models);
    const validate = pick(
      available.agy && execute.provider !== "agy"
        ? "agy"
        : review.provider === "codex"
          ? "claude"
          : "codex",
      models,
    );
    return { execute, review, validate };
  });
  return (
    <form
      className="ms-stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (multi) {
          void coordinate({
            title,
            objective,
            criteria,
            team,
            adaptive,
            goalId: selected || undefined,
            repositories: repos,
          });
          return;
        }
        void create(
          {
            title,
            adaptive,
            objective,
            criteria,
            watchId: watchId || undefined,
            sourceThreadId: source?.id,
            goalId: selected || undefined,
            stages,
            team,
          },
          !!source || !stages.length,
        );
      }}
    >
      {source ? (
        <div className="ms-note">
          El revisor recibe el pedido y la última respuesta. Si existe un espacio aislado del
          agente, también podrá inspeccionarlo. El hilo original se conserva.
        </div>
      ) : (
        <label>
          Objetivo vinculado
          <select
            value={selected}
            onChange={(e) => {
              const g = goals.find((g) => g.id === e.target.value);
              setSelected(e.target.value);
              if (g) {
                setTitle(g.title.slice(0, 160));
                setObjective(g.description || g.title);
                setCriteria(g.successCriteria);
                setWatchId(localRepo(g, watched));
              }
            }}
          >
            <option value="">Sin vincular</option>
            {goals
              .filter((g) => g.status === "active")
              .map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
          </select>
        </label>
      )}
      <label>
        Título
        <input
          required
          maxLength={160}
          placeholder="Ej. Preparar la próxima versión"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        {source ? "Qué revisar" : "Objetivo"}
        <textarea
          rows={2}
          required
          maxLength={2400}
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          placeholder="Describí el resultado que querés conseguir"
        />
      </label>
      <label>
        Criterio de éxito
        <textarea
          rows={2}
          required
          maxLength={600}
          value={criteria}
          onChange={(e) => setCriteria(e.target.value)}
          placeholder="Qué tiene que comprobar el validador"
        />
      </label>
      {!source && (
        <label className="ms-consent">
          <input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} />
          Coordinar varios repositorios
        </label>
      )}
      {multi && (
        <section>
          <h3>Orden de las entregas</h3>
          <p>
            Cada repositorio recibe los resultados verificados de los anteriores. Elegí entre dos y
            cinco clones de confianza.
          </p>
          {local.length < 2 && (
            <p className="ms-note">Agregá repositorios con rutas locales en Configuración → Contexto.</p>
          )}
          {repos.map((row, i) => (
            <div className="ms-stage-editor" key={i}>
              <label>
                Repositorio {i + 1}
                <select
                  required
                  value={row.watchId}
                  onChange={(e) =>
                    setRepos(repos.map((r, n) => (i === n ? { ...r, watchId: e.target.value } : r)))
                  }
                >
                  <option value="">Elegí un clon</option>
                  {local.map((w) => (
                    <option
                      key={w.id}
                      value={w.id}
                      disabled={repos.some(
                        (r, j) => i !== j && local.find((x) => x.id === r.watchId)?.repo === w.repo,
                      )}
                    >
                      {w.repo} · {w.localPath}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Trabajo en el repositorio {i + 1}
                <textarea
                  rows={2}
                  required
                  maxLength={350}
                  value={row.assignment}
                  placeholder={
                    i === 0 ? "Definir el contrato de la API" : "Integrar el contrato ya verificado"
                  }
                  onChange={(e) =>
                    setRepos(
                      repos.map((r, n) => (i === n ? { ...r, assignment: e.target.value } : r)),
                    )
                  }
                />
              </label>
              <div className="ms-line">
                {i > 0 && (
                  <button
                    type="button"
                    className="btn-outline"
                    onClick={() => {
                      const copy = repos.slice();
                      [copy[i], copy[i - 1]] = [copy[i - 1], copy[i]];
                      setRepos(copy);
                    }}
                  >
                    Subir en el orden
                  </button>
                )}
                {repos.length > 2 && (
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => setRepos(repos.filter((_, n) => n !== i))}
                  >
                    Quitar
                  </button>
                )}
              </div>
            </div>
          ))}
          {repos.length < 5 && (
            <button
              type="button"
              className="btn-outline"
              onClick={() => setRepos([...repos, { watchId: "", assignment: "" }])}
            >
              Agregar repositorio
            </button>
          )}
        </section>
      )}
      {!source && !multi && <Workspace watchId={watchId} watched={watched} onChange={setWatchId} />}
      {!source && !multi && (
        <section>
          <h3>Plan de trabajo</h3>
          {!stages.length && (
            <p>
              El agente puede proponer las etapas. Vas a poder revisarlas antes de iniciar la
              ejecución.
            </p>
          )}
          <StageEditor stages={stages} change={setStages} />
        </section>
      )}
      <section>
        <h3>Modelos</h3>
        <label>
          Cómo elegir los modelos
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="default">Usar preferencia de Rendimiento</option>
            <option value="adaptive">Adaptar modelo y esfuerzo por rol</option>
            <option value="manual">Mantener mi elección manual</option>
          </select>
          <small>
            La adaptación conserva los proveedores elegidos y la revisión independiente.
          </small>
        </label>
        <TeamEditor
          team={team}
          setTeam={setTeam}
          lockWorker={!!source}
          models={models}
          available={available}
        />
      </section>
      <footer>
        <button className="btn-primary">
          {multi
            ? "Guardar secuencia"
            : source
              ? "Iniciar revisión"
              : stages.length
                ? "Guardar borrador"
                : "Generar plan"}
        </button>
      </footer>
    </form>
  );
}

type Control = (action: MissionAction, options?: MissionOptions) => Promise<void>;
function Detail({
  m,
  missions,
  choose,
  control,
  onUpdate,
  threads,
  models,
  available,
  watched,
  onThread,
}: Props & { m: Mission; control: Control; choose: (id: string) => void }) {
  const [adaptive, setAdaptive] = useState(!!m.adaptive);
  const sequence = m.sequence;
  const group = sequence?.items.map((item) => missions.find((x) => x.id === item.id)) ?? [];
  const waiting = sequence && group.slice(0, sequence.index).some((x) => x?.status !== "done");
  const locked = !!sequence && group.slice(sequence.index + 1).some((x) => x?.status !== "draft");
  const [guidance, setGuidance] = useState("");
  const [stages, setStages] = useState<StageInput[]>(m.stages);
  const [watchId, setWatchId] = useState(m.watchId ?? "");
  const [autoVerify, setAutoVerify] = useState(m.autoVerify ?? false);
  const [repairLimit, setRepairLimit] = useState(m.repairLimit ?? 0);
  const [team, setTeam] = useState(m.team);
  const [cancel, setCancel] = useState(false);
  const draft = m.status === "draft";
  const resume = m.status === "blocked" || m.status === "paused";
  const finished = m.status === "done" || m.status === "cancelled";
  const hasDelivery =
    (m.status === "done" || m.status === "verification") &&
    m.watchId &&
    !m.simulated &&
    !m.sourceThreadId;
  const review = !!m.sourceThreadId;
  const count = progress(m);
  return (
    <div className="ms-stack">
      <section>
        <div className="ms-line">
          <span className="ms-state" data-status={m.status}>
            {m.origin?.pr && m.delivery?.status === "published"
              ? "PR actualizado"
              : hasDelivery && m.delivery
                ? deliveryLabels[m.delivery.status]
                : labels[m.status]}
            {m.simulated ? " · Demo" : ""}
          </span>
          <small>
            {m.stages.length ? `${count} de ${m.stages.length} etapas` : "Planificación"}
          </small>
        </div>
        {!!m.stages.length && (
          <progress value={count} max={m.stages.length} aria-label="Etapas completadas" />
        )}
        <h2>{m.title}</h2>
        {sequence && (
          <div className="ms-sequence">
            <strong>
              {sequence.title} · {group.filter((x) => x?.status === "done").length}/{group.length}
            </strong>
            {sequence.items.map((item, i) => (
              <button
                type="button"
                key={item.id}
                aria-current={item.id === m.id}
                disabled={!group[i]}
                onClick={() => choose(item.id)}
              >
                <span>
                  {i + 1} · {item.repo}
                </span>
                <small>{group[i] ? labels[group[i]!.status] : "Cargando"}</small>
                <small>{item.assignment}</small>
              </button>
            ))}
            {waiting && <small>Esperando la verificación de las entregas anteriores.</small>}
            {!!sequence.handoff?.length && (
              <details>
                <summary>Resultados recibidos</summary>
                {sequence.handoff.map((item) => (
                  <article key={item.repo}>
                    <strong>{item.repo}</strong>
                    <p>{item.summary}</p>
                    <small>{item.checks.join(" · ")}</small>
                  </article>
                ))}
              </details>
            )}
          </div>
        )}
        {m.origin && (
          <div className="ms-origin">
            <small>
              Regla · {m.origin.ruleName}
              {m.origin.autoStarted && " · Inicio automático"}
            </small>
            {m.origin.pr && (
              <strong>
                {m.repo} · PR #{m.origin.pr.number} · {m.origin.pr.branch} ·{" "}
                {m.origin.pr.sha.slice(0, 9)}
              </strong>
            )}
            <details>
              <summary>Evento original</summary>
              <p>{m.origin.context}</p>
            </details>
          </div>
        )}
        <p>{m.objective}</p>
        <strong>Criterio de éxito</strong>
        <p>{m.criteria}</p>
        {m.workspace && (
          <div className="ms-path mono">
            {m.branch && <div>{m.branch}</div>}
            {m.workspace}
          </div>
        )}
        {m.reason && (
          <div className="ms-note" role="status">
            {m.reason}
          </div>
        )}
      </section>
      {!!m.repairHistory?.length && (
        <details className="ms-memory">
          <summary>
            Autocorrecciones · {m.repairHistory.filter((a) => a.automatic).length} de{" "}
            {m.repairLimit ?? 0}
          </summary>
          {m.repairHistory.map((a) => (
            <article key={a.at} className="ms-solution">
              <small>
                {a.automatic ? "Automática" : "Manual"} · {a.command}
              </small>
              <p>{a.diagnosis}</p>
            </article>
          ))}
        </details>
      )}
      {m.repo && m.watchId && !m.simulated && <SolutionsPanel m={m} />}
      {hasDelivery && (
        <DeliveryPanel
          m={m}
          onUpdate={onUpdate}
          locked={locked}
          groupReady={group.every((x) => x?.status === "done")}
          key={m.delivery?.report.startedAt ?? "new"}
        />
      )}
      {draft && !review && !sequence ? (
        <section>
          {!m.origin && <Workspace watched={watched} watchId={watchId} onChange={setWatchId} />}
          {watchId && !m.simulated && (
            <>
              <label className="ms-consent">
                <input
                  type="checkbox"
                  checked={autoVerify}
                  onChange={(e) => setAutoVerify(e.target.checked)}
                />
                Verificar automáticamente al terminar las etapas
              </label>
              <small>{checkHelp} La publicación siempre requiere aprobación.</small>
              {autoVerify && (
                <label>
                  Si falla una prueba o compilación
                  <select
                    value={repairLimit}
                    onChange={(e) => setRepairLimit(Number(e.target.value))}
                  >
                    <option value="0">Esperar mi indicación</option>
                    <option value="1">Corregir y verificar una vez</option>
                    <option value="2">Corregir y verificar hasta dos veces</option>
                  </select>
                  <small>
                    Cada intento vuelve a pasar por ejecución, revisión y validación. Puede consumir
                    IA.
                  </small>
                </label>
              )}
            </>
          )}
          <h3>Revisá las etapas</h3>
          <StageEditor stages={stages} change={setStages} />
        </section>
      ) : (
        <div>
          {m.stages.map((s, i) => (
            <div className="ms-step" key={i} data-active={!s.done && m.stage === i + 1}>
              <span>{s.done ? "✓" : i + 1}</span>
              <div>
                <strong>{s.title}</strong>
                <p>{s.criteria}</p>
                <small>
                  {s.done
                    ? "Validada"
                    : m.stage === i + 1 && !finished
                      ? PHASE_LABELS[m.phase]
                      : "Pendiente"}
                  {s.dependsOn.length ? ` · Depende de ${s.dependsOn.join(", ")}` : ""}
                  {s.repairs ? ` · Correcciones ${s.repairs}/${MAX_REPAIRS}` : ""}
                </small>
                {s.correction && <p>{s.correction}</p>}
              </div>
            </div>
          ))}
        </div>
      )}
      {draft && sequence && !waiting && (
        <div className="ms-origin">
          <strong>Inicio en orden con verificación obligatoria</strong>
          <small>
            {checkHelp} Cada repositorio se publica con tu autorización después de verificar la
            secuencia completa.
          </small>
          <label>
            Autocorrecciones por repositorio
            <select value={repairLimit} onChange={(e) => setRepairLimit(Number(e.target.value))}>
              <option value="0">Ninguna</option>
              <option value="1">Una</option>
              <option value="2">Dos</option>
            </select>
          </label>
        </div>
      )}
      {(draft || resume) && !waiting && (
        <details open={draft}>
          <summary>Modelos por rol</summary>
          <label className="ms-consent">
            <input
              type="checkbox"
              checked={adaptive}
              onChange={(e) => setAdaptive(e.target.checked)}
            />
            Adaptar modelo y esfuerzo dentro de cada proveedor
          </label>
          <TeamEditor
            team={team}
            models={models}
            available={available}
            setTeam={setTeam}
            lockWorker={review || (resume && m.phase !== "execute" && m.phase !== "plan")}
            lockReviewer={resume && m.phase === "validate"}
          />
        </details>
      )}
      {resume && (
        <label>
          Indicación para reanudar
          <textarea
            rows={2}
            maxLength={1600}
            placeholder="Opcional. Indicá cómo resolver el bloqueo."
            value={guidance}
            onChange={(e) => setGuidance(e.target.value)}
          />
        </label>
      )}
      {!finished && !waiting && m.delivery?.status !== "checking" && (
        <footer>
          {cancel ? (
            <>
              <button className="btn-ghost" onClick={() => setCancel(false)}>
                Volver
              </button>
              <button className="btn-outline ms-danger" onClick={() => void control("cancel")}>
                Confirmar cancelación
              </button>
            </>
          ) : (
            <>
              <button className="btn-ghost" onClick={() => setCancel(true)}>
                Cancelar misión
              </button>
              {m.status === "running" && (
                <button className="btn-outline" onClick={() => void control("pause")}>
                  Pausar
                </button>
              )}
              {resume && (
                <button
                  className="btn-primary"
                  onClick={() => void control("resume", { guidance, team, adaptive })}
                >
                  Reanudar
                </button>
              )}
              {draft && (
                <button
                  className="btn-primary"
                  onClick={() =>
                    void control("start", {
                      stages: sequence ? undefined : stages,
                      adaptive,
                      watchId: watchId || null,
                      team,
                      autoVerify,
                      repairLimit,
                    })
                  }
                >
                  {sequence
                    ? "Iniciar secuencia"
                    : review
                      ? "Iniciar revisión"
                      : stages.length
                        ? "Iniciar misión"
                        : "Generar plan"}
                </button>
              )}
            </>
          )}
        </footer>
      )}
      {m.runs.length > 0 && (
        <section>
          <h3>Historial y evidencias</h3>
          {[...m.runs].reverse().map((r, i) => {
            const thread = threads.find((t) => t.id === r.threadId);
            const source = r.threadId === m.sourceThreadId;
            return (
              <article key={r.threadId} className="ms-run">
                <div className="ms-line">
                  <strong>
                    {source
                      ? "Entrega original"
                      : `${r.stage ? String(r.stage) + " · " : ""}${PHASE_LABELS[r.phase]}`}
                  </strong>
                  <span data-verdict={r.verdict}>
                    {source ? "" : r.verdict ? verdicts[r.verdict] : "En curso"}
                  </span>
                </div>
                <small>
                  {thread ? `${thread.provider} · ${thread.model} · ` : ""}
                  {new Date(r.startedAt).toLocaleString("es-AR")}
                </small>
                {r.route && (
                  <div className="ms-note">
                    Selección adaptativa · Complejidad {r.route.complexity}
                    <br />
                    {r.route.reason}
                  </div>
                )}
                {r.summary && <p>{r.summary}</p>}
                {r.evidence && (
                  <details open={i === 0}>
                    <summary>Evidencia</summary>
                    <p>{r.evidence}</p>
                  </details>
                )}
                {thread && (
                  <button className="btn-outline" onClick={() => onThread(r.threadId)}>
                    Abrir hilo ↗
                  </button>
                )}
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}

export default function MissionsDialog(props: Props) {
  const { entry, missions, onUpdate, onClose } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, setId] = useState(entry.id ?? "");
  const [adding, setAdding] = useState(!!entry.source || !!entry.goal);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const m = missions.find((m) => m.id === id);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    dialog.current?.scrollTo(0, 0);
  }, [id, adding]);
  async function perform(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const create: Create = (input, start) =>
    perform(async () => {
      const saved = await daemonApi.createMission(input);
      onUpdate(saved);
      setAdding(false);
      setId(saved.id);
      if (start) onUpdate(await daemonApi.controlMission(saved.id, "start"));
    });
  const control: Control = (action, options) =>
    perform(async () => onUpdate(await daemonApi.controlMission(id, action, options)));
  const coordinate: Coordinate = (input) =>
    perform(async () => {
      const rows = await daemonApi.createSequence(input);
      rows.forEach(onUpdate);
      setAdding(false);
      setId(rows[0].id);
    });
  const [origin, setOrigin] = useState(entry);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="ms-title"
      className="ms-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        {(adding || m) && (
          <button
            className="btn-ghost"
            aria-label="Volver a misiones"
            onClick={() => {
              setId("");
              setAdding(false);
              setError("");
            }}
          >
            ‹
          </button>
        )}
        <h2 id="ms-title">
          {adding
            ? origin.source
              ? "Revisión cruzada"
              : "Nueva misión"
            : m
              ? "Detalle de misión"
              : "Misiones"}
        </h2>
        <button className="btn-ghost" aria-label="Cerrar misiones" onClick={onClose}>
          ×
        </button>
      </header>
      {error && (
        <div className="ms-error" role="alert">
          {error}
        </div>
      )}
      <fieldset disabled={busy}>
        {adding ? (
          <NewMission {...props} entry={origin} create={create} coordinate={coordinate} />
        ) : m ? (
          <Detail
            {...props}
            m={m}
            control={control}
            choose={(next) => {
              setError("");
              setId(next);
            }}
            key={`${m.id}-${m.status}-${m.phase}`}
          />
        ) : (
          <>
            <div className="ms-line ms-intro">
              <p>
                Planificá por etapas y seguí la ejecución, la revisión y la validación de cada
                entrega.
              </p>
              <button
                className="btn-primary"
                onClick={() => {
                  setOrigin({});
                  setAdding(true);
                }}
              >
                + Nueva misión
              </button>
            </div>
            {!missions.length && (
              <div className="ms-empty">
                Acá vas a ver tus misiones y revisiones. También podés iniciar una revisión cruzada
                desde un hilo terminado.
              </div>
            )}
            {missions.map((row) => (
              <button key={row.id} className="ms-row" onClick={() => setId(row.id)}>
                <div className="ms-line">
                  <strong>{row.title}</strong>
                  <span className="ms-state" data-status={row.status}>
                    {labels[row.status]}
                  </span>
                </div>
                <small>
                  {row.simulated ? "Demo · " : ""}
                  {row.origin?.pr
                    ? "PR #" + row.origin.pr.number + " · " + row.repo
                    : row.origin
                      ? "Regla · " + row.origin.ruleName
                      : row.sourceThreadId
                        ? "Revisión cruzada"
                        : "Misión"}{" "}
                  ·{" "}
                  {row.stages.length
                    ? `${progress(row)}/${row.stages.length} etapas`
                    : "Planificación"}
                  {row.status === "running" ? " · " + PHASE_LABELS[row.phase] : ""}
                  {row.delivery &&
                    (row.status === "verification" || row.status === "done") &&
                    " · " +
                      (row.origin?.pr && row.delivery.status === "published"
                        ? "PR actualizado"
                        : deliveryLabels[row.delivery.status])}
                </small>
                {row.reason && <p>{row.reason}</p>}
                {!!row.stages.length && <progress value={progress(row)} max={row.stages.length} />}
              </button>
            ))}
          </>
        )}
      </fieldset>
    </dialog>
  );
}
