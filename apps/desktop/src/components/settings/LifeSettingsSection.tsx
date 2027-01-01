import { useMemo, useState, type FormEvent } from "react";
import {
  LIFE_DOMAINS,
  lifeDomainLabel,
  preferenceValue,
  priorityOptions,
  type AgentGoal,
  type AgentSchedule,
  type GoalStatus,
  type LifeDomain,
  type Mission,
  type PersonalTask,
  type PreferenceState,
  type ScheduleKind,
  type TaskPriority,
  type TaskStatus,
} from "@agente-proactivo/shared";
import type { MissionEntry } from "../MissionsDialog";

export interface LifeSettingsSectionProps {
  missions: Mission[];
  goals: AgentGoal[];
  tasks: PersonalTask[];
  schedules: AgentSchedule[];
  preferences?: PreferenceState;
  onOpenMissions: (entry: MissionEntry) => void;
  onOpenPlanning: (mode: "day" | "report") => void;
  onCreateGoal: (input: {
    title: string;
    successCriteria?: string;
    domain?: LifeDomain;
    repo?: string | null;
    cadenceMinutes?: number;
  }) => Promise<void>;
  onUpdateGoal: (id: string, patch: { status?: GoalStatus }) => Promise<void>;
  onDeleteGoal: (id: string) => Promise<void>;
  onRunGoal: (id: string) => Promise<void>;
  onCreateTask: (input: {
    title: string;
    domain?: LifeDomain;
    priority?: TaskPriority;
    dueAt?: string | null;
  }) => Promise<void>;
  onUpdateTask: (
    id: string,
    patch: Partial<{ status: TaskStatus; priority: TaskPriority }>,
  ) => Promise<void>;
  onDeleteTask: (id: string) => Promise<void>;
  onCreateSchedule: (input: {
    title: string;
    prompt: string;
    kind: ScheduleKind;
    cronExpr?: string | null;
    runAt?: string | null;
  }) => Promise<void>;
  onToggleSchedule: (id: string, enabled: boolean) => Promise<void>;
  onDeleteSchedule: (id: string) => Promise<void>;
  onRunSchedule: (id: string) => Promise<void>;
}

function formatShortTime(iso: string | null) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("es-AR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso.slice(0, 16);
  }
}

function cadenceLabel(min: number) {
  return min <= 0
    ? "manual"
    : min < 60
      ? `cada ${min}m`
      : min % 60 === 0
        ? `cada ${min / 60}h`
        : `cada ${min}m`;
}

export function LifeSettingsSection({
  missions,
  goals,
  tasks,
  schedules,
  preferences,
  onOpenMissions,
  onOpenPlanning,
  onCreateGoal,
  onUpdateGoal,
  onDeleteGoal,
  onRunGoal,
  onCreateTask,
  onUpdateTask,
  onDeleteTask,
  onCreateSchedule,
  onToggleSchedule,
  onDeleteSchedule,
  onRunSchedule,
}: LifeSettingsSectionProps) {
  // Personal Inbox form state
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDomain, setTaskDomain] = useState<LifeDomain>("personal");
  const [taskPriority, setTaskPriority] = useState<TaskPriority | "">("");
  const [taskDue, setTaskDue] = useState("");
  const [showDoneTasks, setShowDoneTasks] = useState(false);

  // Goals form state
  const [goalTitle, setGoalTitle] = useState("");
  const [goalCriteria, setGoalCriteria] = useState("");
  const [goalDomain, setGoalDomain] = useState<LifeDomain>("personal");
  const [goalRepo, setGoalRepo] = useState("");
  const [goalCadence, setGoalCadence] = useState(1440);
  const [runningGoalId, setRunningGoalId] = useState<string | null>(null);

  // Schedules form state
  const [schTitle, setSchTitle] = useState("");
  const [schPrompt, setSchPrompt] = useState("");
  const [schWhen, setSchWhen] = useState("0 9 * * *");
  const [schError, setSchError] = useState<string | null>(null);

  const activeMissions = useMemo(
    () => missions.filter((m) => m.status !== "done" && m.status !== "cancelled"),
    [missions],
  );
  const openTasks = useMemo(() => tasks.filter((t) => t.status !== "done"), [tasks]);
  const doneTasks = useMemo(() => tasks.filter((t) => t.status === "done"), [tasks]);
  const preferredPriority = preferences?.items.find(
    (item) => item.key === `priority.${taskDomain}` && item.status === "active",
  );

  const handleAddTask = async (e: FormEvent) => {
    e.preventDefault();
    const title = taskTitle.trim();
    if (!title) return;
    await onCreateTask({
      title,
      domain: taskDomain,
      priority: taskPriority || undefined,
      dueAt: taskDue.trim() || null,
    });
    setTaskTitle("");
    setTaskDue("");
    setTaskPriority("");
  };

  const handleAddGoal = async (e: FormEvent) => {
    e.preventDefault();
    const title = goalTitle.trim();
    if (!title) return;
    await onCreateGoal({
      title,
      successCriteria: goalCriteria.trim() || undefined,
      domain: goalDomain,
      repo: goalDomain === "dev" ? goalRepo.trim() || null : null,
      cadenceMinutes: goalCadence,
    });
    setGoalTitle("");
    setGoalCriteria("");
    setGoalRepo("");
  };

  const handleAddSchedule = async (e: FormEvent) => {
    e.preventDefault();
    setSchError(null);
    const title = schTitle.trim();
    const when = schWhen.trim();
    if (!title || !when) return;

    const isCron = when.split(/\s+/).length === 5;
    try {
      await onCreateSchedule({
        title,
        prompt: schPrompt.trim() || title,
        kind: isCron ? "cron" : "once",
        cronExpr: isCron ? when : null,
        runAt: isCron ? null : when,
      });
      setSchTitle("");
      setSchPrompt("");
    } catch (err) {
      setSchError(err instanceof Error ? err.message : "Horario inválido");
    }
  };

  return (
    <div className="st-stack">
      {/* Quick access cards: Misiones, Plan diario, Rendimiento */}
      <div className="st-block">
        <div className="st-block-head">
          <h3 className="st-block-title">Herramientas y seguimiento</h3>
        </div>
        <div className="st-action-grid">
          <button
            type="button"
            className="st-option-card st-action-card"
            onClick={() => onOpenMissions({})}
          >
            <span className="st-option-icon" aria-hidden>
              <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="10" cy="10" r="8" />
                <circle cx="10" cy="10" r="4.3" />
                <circle cx="10" cy="10" r="1.2" />
              </svg>
            </span>
            <span className="st-option-title">Misiones</span>
            <span className="st-option-desc">
              {activeMissions.length
                ? `${activeMissions.length} en seguimiento activo`
                : "Crear, supervisar o revisar misiones"}
            </span>
          </button>

          <button
            type="button"
            className="st-option-card st-action-card"
            onClick={() => onOpenPlanning("day")}
          >
            <span className="st-option-icon" aria-hidden>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="18" height="18" rx="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
            </span>
            <span className="st-option-title">Plan diario</span>
            <span className="st-option-desc">
              Agenda, bloques de foco y pendientes del día
            </span>
          </button>

          <button
            type="button"
            className="st-option-card st-action-card"
            onClick={() => onOpenPlanning("report")}
          >
            <span className="st-option-icon" aria-hidden>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="20" x2="18" y2="10" />
                <line x1="12" y1="20" x2="12" y2="4" />
                <line x1="6" y1="20" x2="6" y2="14" />
              </svg>
            </span>
            <span className="st-option-title">Rendimiento</span>
            <span className="st-option-desc">
              Historial de ejecución, uso y métricas
            </span>
          </button>
        </div>
      </div>

      {/* Personal Inbox Tasks */}
      <div className="st-block">
        <div className="st-block-head">
          <h3 className="st-block-title">Inbox de pendientes ({openTasks.length})</h3>
          {doneTasks.length > 0 && (
            <button
              type="button"
              className="btn-ghost mono st-mini-btn"
              onClick={() => setShowDoneTasks((v) => !v)}
            >
              {showDoneTasks ? "Ocultar hechos" : `Hechos (${doneTasks.length})`}
            </button>
          )}
        </div>

        <div className="st-card-group">
          {openTasks.length === 0 ? (
            <div className="st-empty-row">
              Sin pendientes abiertos. Anotá uno abajo o decile al chat{" "}
              <em>"anotame pagar el seguro el viernes"</em>.
            </div>
          ) : (
            openTasks.map((tk) => {
              const isOverdue = Boolean(tk.dueAt) && Date.parse(tk.dueAt!) < Date.now();
              return (
                <div key={tk.id} className="st-list-row">
                  <button
                    type="button"
                    className="task-check"
                    title="Marcar completado"
                    onClick={() => void onUpdateTask(tk.id, { status: "done" })}
                  />
                  <div className="st-list-main">
                    <div className="st-list-title">
                      {tk.priority === "high" && (
                        <span
                          title="Prioridad alta"
                          className="st-dot"
                          style={{ background: "var(--sig-err)" }}
                        />
                      )}
                      <span>{tk.title}</span>
                    </div>
                    <div
                      className="mono st-list-meta"
                      style={{ color: isOverdue ? "var(--sig-err)" : "var(--ink-3)" }}
                    >
                      <span className="domain-pill">{lifeDomainLabel(tk.domain)}</span>
                      {(preferences?.enabled ||
                        preferences?.items.some(
                          (i) => i.status === "active" && i.key === `priority.${tk.domain}`,
                        )) && (
                        <select
                          aria-label={`Prioridad de ${tk.title}`}
                          value={tk.priority}
                          className="st-inline-select"
                          onChange={(e) =>
                            void onUpdateTask(tk.id, {
                              priority: e.target.value as TaskPriority,
                            })
                          }
                        >
                          {Object.entries(priorityOptions).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      )}
                      {tk.dueAt && (
                        <span>
                          {isOverdue ? "vencida · " : ""}
                          {formatShortTime(tk.dueAt)}
                        </span>
                      )}
                      {tk.source === "gmail" && <span>· gmail</span>}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn-ghost st-icon-btn"
                    title="Eliminar pendiente"
                    onClick={() => void onDeleteTask(tk.id)}
                  >
                    ✕
                  </button>
                </div>
              );
            })
          )}

          {showDoneTasks &&
            doneTasks.slice(0, 8).map((tk) => (
              <div key={tk.id} className="st-list-row is-muted">
                <button
                  type="button"
                  className="task-check is-done"
                  title="Reabrir"
                  onClick={() => void onUpdateTask(tk.id, { status: "open" })}
                >
                  ✓
                </button>
                <span className="st-list-main st-strike">{tk.title}</span>
                <button
                  type="button"
                  className="btn-ghost st-icon-btn"
                  title="Eliminar"
                  onClick={() => void onDeleteTask(tk.id)}
                >
                  ✕
                </button>
              </div>
            ))}

          <form onSubmit={(e) => void handleAddTask(e)} className="st-form-row">
            <input
              type="text"
              className="st-input"
              value={taskTitle}
              onChange={(e) => setTaskTitle(e.target.value)}
              placeholder="Nuevo pendiente (ej. Llamar al médico, pagar expensas)"
            />
            <div className="st-form-controls">
              <select
                className="st-select"
                value={taskDomain}
                onChange={(e) => setTaskDomain(e.target.value as LifeDomain)}
              >
                {LIFE_DOMAINS.map((d) => (
                  <option key={d} value={d}>
                    {lifeDomainLabel(d)}
                  </option>
                ))}
              </select>
              <select
                className="st-select"
                aria-label="Prioridad del nuevo pendiente"
                value={taskPriority}
                onChange={(e) => setTaskPriority(e.target.value as TaskPriority | "")}
              >
                <option value="">
                  {preferredPriority
                    ? `Preferida · ${preferenceValue(preferredPriority.key, preferredPriority.value)}`
                    : preferences?.enabled
                      ? "Predeterminada · Normal"
                      : "Normal"}
                </option>
                {(preferredPriority || preferences?.enabled || taskPriority === "normal") && (
                  <option value="normal">Normal</option>
                )}
                <option value="high">Alta</option>
                <option value="low">Baja</option>
              </select>
              <input
                type="text"
                className="st-input mono"
                style={{ flex: 1, minWidth: 110 }}
                value={taskDue}
                onChange={(e) => setTaskDue(e.target.value)}
                placeholder="+2h o YYYY-MM-DD"
              />
              <button type="submit" className="btn-primary st-submit-btn">
                Anotar
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Persistent Goals by Life Domain */}
      <div className="st-block">
        <div className="st-block-head">
          <h3 className="st-block-title">Objetivos persistentes ({goals.length})</h3>
        </div>

        <div className="st-card-group">
          {goals.length === 0 ? (
            <div className="st-empty-row">
              Define metas continuas por área (salud, finanzas, personal o dev) para que el agente haga seguimiento periódico.
            </div>
          ) : (
            goals.map((g) => (
              <div key={g.id} className="st-goal-row">
                <div className="st-goal-top">
                  <div className="st-list-main">
                    <div className="st-list-title">{g.title}</div>
                    <div className="mono st-list-meta">
                      <span className="domain-pill">{lifeDomainLabel(g.domain)}</span>
                      <span>
                        {g.status} · {cadenceLabel(g.cadenceMinutes)}
                        {g.repo ? ` · ${g.repo}` : ""}
                      </span>
                    </div>
                  </div>

                  <div className="st-row-actions">
                    <button
                      type="button"
                      className="btn-outline st-mini-btn"
                      disabled={runningGoalId === g.id}
                      onClick={async () => {
                        setRunningGoalId(g.id);
                        try {
                          await onRunGoal(g.id);
                        } finally {
                          setRunningGoalId(null);
                        }
                      }}
                    >
                      {runningGoalId === g.id ? "…" : "Evaluar"}
                    </button>
                    {g.status === "active" && (
                      <button
                        type="button"
                        className="btn-outline st-mini-btn"
                        onClick={() => onOpenMissions({ goal: g })}
                      >
                        Misión
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-ghost st-mini-btn"
                      title={g.status === "active" ? "Pausar objetivo" : "Activar objetivo"}
                      onClick={() =>
                        void onUpdateGoal(g.id, {
                          status: g.status === "active" ? "paused" : "active",
                        })
                      }
                    >
                      {g.status === "active" ? "Pausar" : "Activar"}
                    </button>
                    {g.status !== "completed" && (
                      <button
                        type="button"
                        className="btn-ghost st-icon-btn"
                        title="Marcar completado"
                        style={{ color: "var(--sig-ok)" }}
                        onClick={() => void onUpdateGoal(g.id, { status: "completed" })}
                      >
                        ✓
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-ghost st-icon-btn"
                      title="Eliminar objetivo"
                      onClick={() => void onDeleteGoal(g.id)}
                    >
                      ✕
                    </button>
                  </div>
                </div>
                {g.successCriteria && (
                  <div className="st-goal-note">Meta: {g.successCriteria}</div>
                )}
                {g.progressNote && (
                  <div className="st-goal-note is-subtle">Avance: {g.progressNote}</div>
                )}
              </div>
            ))
          )}

          <form onSubmit={(e) => void handleAddGoal(e)} className="st-form-row">
            <input
              type="text"
              className="st-input"
              value={goalTitle}
              onChange={(e) => setGoalTitle(e.target.value)}
              placeholder="Nuevo objetivo (ej. Entrenar 4 veces/semana, cerrar balance)"
            />
            <input
              type="text"
              className="st-input"
              value={goalCriteria}
              onChange={(e) => setGoalCriteria(e.target.value)}
              placeholder="Criterio de éxito (opcional)"
            />
            <div className="st-form-controls">
              <select
                className="st-select"
                value={goalDomain}
                onChange={(e) => setGoalDomain(e.target.value as LifeDomain)}
              >
                {LIFE_DOMAINS.map((d) => (
                  <option key={d} value={d}>
                    {lifeDomainLabel(d)}
                  </option>
                ))}
              </select>
              {goalDomain === "dev" && (
                <input
                  type="text"
                  className="st-input mono"
                  style={{ flex: 1, minWidth: 120 }}
                  value={goalRepo}
                  onChange={(e) => setGoalRepo(e.target.value)}
                  placeholder="owner/repo (opc.)"
                />
              )}
              <select
                className="st-select"
                value={goalCadence}
                onChange={(e) => setGoalCadence(Number(e.target.value))}
              >
                <option value={0}>Manual</option>
                <option value={60}>Cada 1h</option>
                <option value={360}>Cada 6h</option>
                <option value={1440}>Diario</option>
              </select>
              <button type="submit" className="btn-primary st-submit-btn" style={{ marginLeft: "auto" }}>
                Crear
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Schedules (Crons & Self-scheduled follow-ups) */}
      <div className="st-block">
        <div className="st-block-head">
          <h3 className="st-block-title">Schedules y follow-ups ({schedules.length})</h3>
        </div>

        <div className="st-card-group">
          {schedules.length === 0 ? (
            <div className="st-empty-row">
              No hay schedules configurados todavía.
            </div>
          ) : (
            schedules.map((s) => (
              <div
                key={s.id}
                className={`st-setting-row${s.enabled ? "" : " is-muted"}`}
              >
                <div className="st-setting-info">
                  <div className="st-setting-label">{s.title}</div>
                  <div className="st-setting-desc mono">
                    {s.action === "inbox_task" ? "Crear en el Inbox" : s.createdBy} ·{" "}
                    {s.cronExpr ? s.cronExpr : "una vez"} · próx: {formatShortTime(s.nextRunAt)}
                  </div>
                </div>
                <div className="st-row-actions">
                  <button
                    type="button"
                    className="btn-outline st-mini-btn"
                    onClick={() => void onRunSchedule(s.id)}
                  >
                    Ejecutar
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={s.enabled}
                    aria-label={`${s.enabled ? "Desactivar" : "Activar"} ${s.title}`}
                    className={`st-switch${s.enabled ? " is-on" : ""}`}
                    onClick={() => void onToggleSchedule(s.id, !s.enabled)}
                  >
                    <span className="st-switch-thumb" />
                  </button>
                  {s.createdBy !== "system" && (
                    <button
                      type="button"
                      className="btn-ghost st-icon-btn"
                      title="Eliminar schedule"
                      onClick={() => void onDeleteSchedule(s.id)}
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>
            ))
          )}

          <form onSubmit={(e) => void handleAddSchedule(e)} className="st-form-row">
            <input
              type="text"
              className="st-input"
              value={schTitle}
              onChange={(e) => setSchTitle(e.target.value)}
              placeholder="Título del schedule (ej. Resumen matutino)"
            />
            <input
              type="text"
              className="st-input"
              value={schPrompt}
              onChange={(e) => setSchPrompt(e.target.value)}
              placeholder="Qué debe hacer o revisar el agente"
            />
            <div className="st-form-controls">
              <input
                type="text"
                className="st-input mono"
                style={{ flex: 1, minWidth: 140 }}
                value={schWhen}
                onChange={(e) => setSchWhen(e.target.value)}
                placeholder="Cron (0 9 * * *) o delay (+30m)"
              />
              <button type="submit" className="btn-primary st-submit-btn">
                Agendar
              </button>
            </div>
            {schError && <span className="st-error-text">{schError}</span>}
          </form>
        </div>
      </div>
    </div>
  );
}
