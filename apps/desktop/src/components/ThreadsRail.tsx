import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { MissionEntry } from "./MissionsDialog";
import {
  effortLabel,
  findModelOption,
  isProviderId,
  LIFE_DOMAINS,
  lifeDomainLabel,
  priorityOptions,
  preferenceValue,
  type PreferenceState,
  type AgentGoal,
  type AgentSchedule,
  type AgentThread,
  type ConnectorConfig,
  type ConnectorId,
  type ConnectorState,
  type ConnectorTransport,
  type DiscoveredMcpServer,
  type EffortLevel,
  type GoalStatus,
  type LifeDomain,
  type McpServerState,
  type McpTransport,
  type MemoryFile,
  type MemoryFileName,
  type Mission,
  type ModelCatalogMap,
  type PersonalContextSnapshot,
  type PersonalTask,
  type ProactivityState,
  type ProviderId,
  type RemoteAccessInfo,
  type RunTrace,
  type RuntimeState,
  type ScheduleKind,
  type TaskPriority,
  type TaskStatus,
  type WatchedTarget,
} from "@agente-proactivo/shared";
import { PickerStrip } from "./PickerStrip";
import { RichText } from "./RichText";
import { StatusIcon } from "./StatusIcon";
import { StreamingText } from "./StreamingText";

const ProactivityPane = lazy(() =>
  import("./ProactivityPane").then((m) => ({ default: m.ProactivityPane })),
);
const PlanningDialog = lazy(() => import("./PlanningDialog"));
const PreferencesPane = lazy(() => import("./PreferencesPane"));

export type RailTab = "hilos" | "objetivos" | "memoria" | "contexto" | "proactividad";

interface ThreadsRailProps {
  missions: Mission[];
  onMissions: (entry: MissionEntry) => void;
  proactivity?: ProactivityState;
  preferences?: PreferenceState;
  threads: AgentThread[];
  threadStreams: Record<string, string>;
  watched: WatchedTarget[];
  goals: AgentGoal[];
  tasks: PersonalTask[];
  schedules: AgentSchedule[];
  memory: MemoryFile[];
  connectors: ConnectorState[];
  mcpServers: McpServerState[];
  personalContext: PersonalContextSnapshot;
  traces: RunTrace[];
  runtime: RuntimeState;
  availableClis: Record<string, boolean>;
  models: ModelCatalogMap;
  remote: RemoteAccessInfo;
  openThreadId: string | null;
  onRefreshModels: () => Promise<void>;
  onOpenThread: (id: string) => void;
  onCloseThread: () => void;
  onCreateThread: () => void;
  onCancelThread: (id: string) => void;
  onCancelQueuedThreadMessage: (threadId: string, queueId: string) => void;
  onSendThreadMessage: (
    threadId: string,
    text: string,
    override: { provider: ProviderId; model: string; effort: EffortLevel },
  ) => void;
  onUpdateThreadConfig: (
    threadId: string,
    patch: Partial<{
      provider: ProviderId;
      model: string;
      effort: EffortLevel;
      status: "running" | "done" | "cancelled";
    }>,
  ) => void;
  onApproveThread: (threadId: string) => void;
  onRejectThread: (threadId: string) => void;
  onAddWatched: (spec: string, localPath?: string) => void;
  onRemoveWatched: (id: string) => void;
  onScanNow: () => Promise<void>;
  onAskRepo: (repo: string, prNumber: number | null) => void;
  onAskPrompt: (prompt: string) => void;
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
  onUpdateConnector: (
    id: ConnectorId,
    patch: Partial<{
      enabled: boolean;
      transport: ConnectorTransport;
      syncIntervalMs: number;
      config: Partial<ConnectorConfig>;
    }>,
  ) => Promise<void>;
  onSyncConnector: (id: ConnectorId) => Promise<void>;
  onSyncAllConnectors: () => Promise<void>;
  onRunBriefingNow: () => Promise<void>;
  onCreateMcpServer: (input: {
    name: string;
    transport: McpTransport;
    url?: string | null;
    command?: string | null;
    args?: string[];
  }) => Promise<void>;
  onUpdateMcpServer: (
    id: string,
    patch: Partial<{ enabled: boolean; autoApproveReadOnly: boolean }>,
  ) => Promise<void>;
  onDeleteMcpServer: (id: string) => Promise<void>;
  onRefreshMcpServer: (id: string) => Promise<void>;
  onSyncAgyMcpServers: () => Promise<void>;
  onDiscoverMcpServers: () => Promise<DiscoveredMcpServer[]>;
  onImportMcpServer: (entry: DiscoveredMcpServer) => Promise<void>;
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
  onSaveMemory: (name: MemoryFileName, content: string) => Promise<void>;
  onRunDreaming: () => Promise<string>;
  onHidePanel: () => void;
}

export const ThreadsRail = memo(function ThreadsRail({
  missions,
  onMissions,
  proactivity,
  preferences,
  threads,
  threadStreams,
  watched,
  goals,
  tasks,
  schedules,
  memory,
  connectors,
  mcpServers,
  personalContext,
  traces,
  runtime,
  availableClis,
  models,
  remote,
  openThreadId,
  onRefreshModels,
  onOpenThread,
  onCloseThread,
  onCreateThread,
  onCancelThread,
  onCancelQueuedThreadMessage,
  onSendThreadMessage,
  onUpdateThreadConfig,
  onApproveThread,
  onRejectThread,
  onAddWatched,
  onRemoveWatched,
  onScanNow,
  onAskRepo,
  onAskPrompt,
  onCreateGoal,
  onUpdateGoal,
  onDeleteGoal,
  onRunGoal,
  onCreateTask,
  onUpdateTask,
  onDeleteTask,
  onUpdateConnector,
  onSyncConnector,
  onSyncAllConnectors,
  onRunBriefingNow,
  onCreateMcpServer,
  onUpdateMcpServer,
  onDeleteMcpServer,
  onRefreshMcpServer,
  onSyncAgyMcpServers,
  onDiscoverMcpServers,
  onImportMcpServer,
  onCreateSchedule,
  onToggleSchedule,
  onDeleteSchedule,
  onRunSchedule,
  onSaveMemory,
  onRunDreaming,
  onHidePanel,
}: ThreadsRailProps) {
  const [planning,setPlanning]=useState<"day"|"report"|null>(null);
  const [tab, setTab] = useState<RailTab>("hilos");
  const [replyInput, setReplyInput] = useState("");
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [repoSpec, setRepoSpec] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [scanning, setScanning] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);

  // Personal Inbox form state
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDomain, setTaskDomain] = useState<LifeDomain>("personal");
  const [taskPriority, setTaskPriority] = useState<TaskPriority | "">("");
  const preferredPriority = preferences?.items.find(
    (item) => item.key === `priority.${taskDomain}` && item.status === "active",
  );
  const [taskDue, setTaskDue] = useState("");
  const [showDoneTasks, setShowDoneTasks] = useState(false);

  // Goals form state
  const [goalTitle, setGoalTitle] = useState("");
  const [goalCriteria, setGoalCriteria] = useState("");
  const [goalDomain, setGoalDomain] = useState<LifeDomain>("personal");
  const [goalRepo, setGoalRepo] = useState("");
  const [goalCadence, setGoalCadence] = useState(1440);
  const [runningGoalId, setRunningGoalId] = useState<string | null>(null);

  // Connectors & MCP Bridge state
  const [syncingConnId, setSyncingConnId] = useState<string | null>(null);
  const [runningBriefing, setRunningBriefing] = useState(false);
  const [gmailQueryDraft, setGmailQueryDraft] = useState<string | null>(null);
  const [showGmailQuery, setShowGmailQuery] = useState(false);
  const [discoveredMcp, setDiscoveredMcp] = useState<DiscoveredMcpServer[]>([]);
  const [syncingAgyMcp, setSyncingAgyMcp] = useState(false);
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [mcpName, setMcpName] = useState("");
  const [mcpTransport, setMcpTransport] = useState<McpTransport>("http");
  const [mcpUrl, setMcpUrl] = useState("");
  const [mcpCmd, setMcpCmd] = useState("");
  const [expandedMcpId, setExpandedMcpId] = useState<string | null>(null);

  // Schedules form state
  const [schTitle, setSchTitle] = useState("");
  const [schPrompt, setSchPrompt] = useState("");
  const [schWhen, setSchWhen] = useState("0 9 * * *");
  const [schError, setSchError] = useState<string | null>(null);

  // Memory editor state
  const [activeMemFile, setActiveMemFile] = useState<MemoryFileName>("AGENTS.md");
  const [memDraft, setMemDraft] = useState("");
  const [memDirty, setMemDirty] = useState(false);
  const [memSavedNotice, setMemSavedNotice] = useState(false);
  const [dreamNotice, setDreamNotice] = useState<string | null>(null);

  const threadScrollRef = useRef<HTMLDivElement | null>(null);
  const replyInputRef = useRef<HTMLInputElement | null>(null);
  const wasThreadStreamingRef = useRef<Record<string, boolean>>({});
  const streamedThreadChatIdsRef = useRef<Set<string>>(new Set());

  const activeThread = useMemo(
    () => (openThreadId ? threads.find((t) => t.id === openThreadId) ?? null : null),
    [openThreadId, threads],
  );
  const activeThreadStream = activeThread ? threadStreams[activeThread.id] ?? "" : "";
  const mission = useMemo(
    () =>
      activeThread &&
      missions.find(
        (m) =>
          m.sourceThreadId !== activeThread.id &&
          m.runs.some((run) => run.threadId === activeThread.id),
      ),
    [activeThread, missions],
  );
  const activeMissions = useMemo(
    () => missions.filter((m) => m.status !== "done" && m.status !== "cancelled"),
    [missions],
  );
  const goalsById = useMemo(() => new Map(goals.map((g) => [g.id, g])), [goals]);
  const activeThreadStepsById = useMemo(
    () => new Map((activeThread?.steps ?? []).map((s) => [s.id, s])),
    [activeThread?.steps],
  );

  if (activeThread) {
    if (activeThreadStream.length > 0) {
      wasThreadStreamingRef.current[activeThread.id] = true;
    } else if (wasThreadStreamingRef.current[activeThread.id]) {
      const last = activeThread.chat[activeThread.chat.length - 1];
      if (last?.role === "assistant") {
        streamedThreadChatIdsRef.current.add(last.id);
      }
      wasThreadStreamingRef.current[activeThread.id] = false;
    }
  }
  const activeThreadQueuedItems = activeThread
    ? runtime.queuedThreadMessages?.[activeThread.id] ?? []
    : [];
  const activeThreadQueued = activeThreadQueuedItems.length;
  const activeThreadHasRun = activeThread
    ? activeThread.steps.length > 0 ||
      activeThread.chat.some((c) => c.role === "user")
    : false;
  const activeGoalCount = useMemo(
    () => goals.filter((g) => g.status === "active").length,
    [goals],
  );
  const openTasks = useMemo(() => tasks.filter((t) => t.status !== "done"), [tasks]);
  const doneTasks = useMemo(() => tasks.filter((t) => t.status === "done"), [tasks]);
  const lifeBadgeCount = openTasks.length + activeGoalCount;

  useEffect(() => {
    if (openThreadId) setTab("hilos");
  }, [openThreadId]);

  useEffect(() => {
    const el = threadScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeThread?.chat.length, activeThread?.steps.length, activeThreadStream]);

  const currentMemObj =
    memory.find((f) => f.name === activeMemFile) ?? memory[0] ?? null;

  useEffect(() => {
    if (currentMemObj && !memDirty) {
      setMemDraft(currentMemObj.content);
    }
  }, [currentMemObj?.name, currentMemObj?.updatedAt, memDirty]);

  const handleReplySubmit = (e: FormEvent) => {
    e.preventDefault();
    const text = replyInput.trim();
    if (!text || !activeThread) return;
    setReplyInput("");
    onSendThreadMessage(activeThread.id, text, {
      provider: activeThread.provider,
      model: activeThread.model,
      effort: activeThread.effort,
    });
  };

  const handleAddWatch = (e: FormEvent) => {
    e.preventDefault();
    const spec = repoSpec.trim();
    if (!spec) return;
    onAddWatched(spec, localPath.trim() || undefined);
    setRepoSpec("");
    setLocalPath("");
  };

  const handleManualScan = async () => {
    setScanning(true);
    try {
      await onScanNow();
    } finally {
      setTimeout(() => setScanning(false), 450);
    }
  };

  const handleRefreshModels = async () => {
    setRefreshingModels(true);
    try {
      await onRefreshModels();
    } finally {
      setRefreshingModels(false);
    }
  };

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

  const handleSyncAgyMcp = async () => {
    setSyncingAgyMcp(true);
    try {
      await onSyncAgyMcpServers();
      const list = await onDiscoverMcpServers();
      setDiscoveredMcp(list.filter((d) => !d.alreadyImported));
    } finally {
      setSyncingAgyMcp(false);
    }
  };

  const handleAddMcp = async (e: FormEvent) => {
    e.preventDefault();
    const name = mcpName.trim();
    if (!name) return;
    if (mcpTransport === "http") {
      if (!mcpUrl.trim()) return;
      await onCreateMcpServer({ name, transport: "http", url: mcpUrl.trim() });
    } else {
      const parts = mcpCmd.trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) return;
      await onCreateMcpServer({
        name,
        transport: "stdio",
        command: parts[0],
        args: parts.slice(1),
      });
    }
    setMcpName("");
    setMcpUrl("");
    setMcpCmd("");
    setShowAddMcp(false);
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

  const handleSaveMem = async () => {
    if (!currentMemObj) return;
    await onSaveMemory(currentMemObj.name, memDraft);
    setMemDirty(false);
    setMemSavedNotice(true);
    setTimeout(() => setMemSavedNotice(false), 1600);
  };

  const handleDreamNow = async () => {
    setDreamNotice(null);
    const msg = await onRunDreaming();
    setDreamNotice(msg);
    setTimeout(() => setDreamNotice(null), 4000);
  };

  const formatDuration = (ms: number) =>
    ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;

  const formatCost = (usd: number) =>
    usd > 0 && usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(3)}`;

  const cleanPreview = (text: string) =>
    text
      .replace(/[#*_`>~]+/g, "")
      .replace(/\s+/g, " ")
      .trim();

  const formatShortTime = (iso: string | null) => {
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
  };

  const cadenceLabel = (min: number) =>
    min <= 0
      ? "manual"
      : min < 60
        ? `cada ${min}m`
        : min % 60 === 0
          ? `cada ${min / 60}h`
          : `cada ${min}m`;

  const watchDotColor = (s: WatchedTarget["status"]) =>
    s === "err"
      ? "var(--sig-err)"
      : s === "warn"
        ? "var(--sig-warn)"
        : s === "ok"
          ? "var(--sig-ok)"
          : "var(--ink-3)";

  const traceDotColor = (s: RunTrace["status"]) =>
    s === "ok"
      ? "var(--sig-ok)"
      : s === "running"
        ? "var(--sig-warn)"
        : s === "cancelled" || s === "interrupted"
          ? "var(--ink-3)"
          : "var(--sig-err)";

  return (
    <aside className="right-panel">
      {/* Top Tabs: Hilos | Objetivos | Memoria | Contexto | + */}
      <div className="rail-topbar" style={{ padding: "0 10px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 2,
            minWidth: 0,
            overflowX: "auto",
            scrollbarWidth: "none",
          }}
        >
          <button
            type="button"
            className={`rail-tab ${tab === "hilos" ? "active" : ""}`}
            onClick={() => setTab("hilos")}
          >
            <span>Hilos</span>
            <span className="mono" style={{ color: "var(--ink-3)" }}>
              {threads.length}
            </span>
          </button>

          <button
            type="button"
            className={`rail-tab ${tab === "objetivos" ? "active" : ""}`}
            onClick={() => setTab("objetivos")}
          >
            <span>Vida</span>
            {lifeBadgeCount > 0 && (
              <span className="mono" style={{ color: "var(--ink-3)" }}>
                {lifeBadgeCount}
              </span>
            )}
          </button>

          {proactivity && (
            <button type="button" className={`rail-tab ${tab === "proactividad" ? "active" : ""}`}
              onClick={() => setTab("proactividad")}>
              Proactividad
              {proactivity.focusReason && <span className="focus-indicator" title={proactivity.focusReason} />}
            </button>
          )}
          <button
            type="button"
            className={`rail-tab ${tab === "memoria" ? "active" : ""}`}
            onClick={() => setTab("memoria")}
          >
            <span>Memoria</span>
            {preferences?.items.some((item) => item.status === "suggested") && (
              <span className="focus-indicator" title="Preferencias para revisar" />
            )}
            {runtime.pendingMemorySignals > 0 && (
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 999,
                  background: "var(--sig-warn)",
                  display: "inline-block",
                }}
                title={`${runtime.pendingMemorySignals} señales pendientes de Dreaming`}
              />
            )}
          </button>

          <button
            type="button"
            className={`rail-tab ${tab === "contexto" ? "active" : ""}`}
            onClick={() => setTab("contexto")}
          >
            <span>Contexto</span>
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
          <button
            type="button"
            className="btn-ghost"
            title="Nuevo hilo manual"
            onClick={onCreateThread}
            style={{
              width: 26,
              height: 26,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>

          <button
            type="button"
            className="btn-ghost"
            title="Ocultar panel"
            onClick={onHidePanel}
            style={{
              width: 26,
              height: 26,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </div>
      </div>

      {((tab === "hilos" && !activeThread) || tab === "objetivos") && (
        <button className="missions-link" onClick={() => onMissions({})}>
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
            <circle cx="10" cy="10" r="8"/><circle cx="10" cy="10" r="4.3"/><circle cx="10" cy="10" r="1"/>
          </svg>
          Misiones
          <span>{activeMissions.length ? `${activeMissions.length} en seguimiento` : "Crear o revisar"}</span>
          <span aria-hidden>›</span>
        </button>
      )}
      {((tab==="hilos" && !activeThread) || tab==="objetivos") && (
        <div className="kp-launch">
          <button onClick={()=>setPlanning("day")}>Plan diario</button>
          <button onClick={()=>setPlanning("report")}>Rendimiento</button>
        </div>
      )}
      {planning && (
        <Suspense fallback={null}>
          <PlanningDialog
            initial={planning}
            close={() => setPlanning(null)}
            revision={[
              personalContext.calendar.syncedAt,
              ...tasks.map((t) => t.updatedAt),
              ...goals.map((g) => g.updatedAt),
              ...(preferences?.items ?? [])
                .filter((item) => item.status === "active" && item.key.startsWith("duration."))
                .map((item) => item.key + "=" + item.value),
            ].join("/")}
            complete={(id) => onUpdateTask(id, { status: "done" })}
          />
        </Suspense>
      )}
      {tab === "proactividad" && proactivity && (
        <Suspense fallback={null}>
          <ProactivityPane state={proactivity} watched={watched} />
        </Suspense>
      )}

      {/* TAB 1A: THREADS LIST */}
      {tab === "hilos" && !activeThread && (
        <div className="thread-list">
          {threads.length === 0 ? (
            <div
              style={{
                padding: 36,
                textAlign: "center",
                fontSize: 12.5,
                color: "var(--ink-3)",
              }}
            >
              Aún no hay hilos activos. Pídele una tarea al agente o pulsa{" "}
              <strong style={{ color: "var(--ink-2)" }}>+</strong> para abrir uno.
            </div>
          ) : (
            threads.map((t) => {
              const lastStep = t.steps[t.steps.length - 1];
              const modelOpt = findModelOption(t.provider, t.model, models);
              const modelText = modelOpt?.label ?? t.model;
              const hasEffort = !modelOpt || modelOpt.supportedEfforts.length > 0;
              const linkedGoal = t.goalId ? goalsById.get(t.goalId) : undefined;
              const threadHasRun =
                t.steps.length > 0 || t.chat.some((c) => c.role === "user");
              const rowStatus =
                t.status === "done" && !threadHasRun ? "idle" : t.status;

              return (
                <div key={t.id} className="thread-row">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 10,
                        minWidth: 0,
                      }}
                    >
                      <span style={{ marginTop: 2 }}>
                        <StatusIcon status={rowStatus} />
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 500,
                            color: "var(--ink-1)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {t.title}
                        </div>
                        <div
                          className="mono"
                          style={{
                            fontSize: 12,
                            color: "var(--ink-3)",
                            marginTop: 2,
                          }}
                        >
                          {t.provider} · {modelText}
                          {hasEffort ? ` · ${effortLabel(t.effort)}` : ""}
                        </div>
                        {linkedGoal && (
                          <div
                            style={{
                              fontSize: 11,
                              color: "var(--ink-2)",
                              marginTop: 3,
                            }}
                          >
                            Objetivo: {linkedGoal.title}
                          </div>
                        )}
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                      {t.status === "running" && (
                        <button
                          type="button"
                          className="btn-ghost"
                          style={{
                            padding: "4px 8px",
                            fontSize: 11.5,
                            color: "var(--sig-err)",
                          }}
                          onClick={() => onCancelThread(t.id)}
                        >
                          Detener
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-outline"
                        style={{ padding: "4px 10px" }}
                        onClick={() => onOpenThread(t.id)}
                      >
                        Ver
                      </button>
                    </div>
                  </div>

                  {lastStep && (
                    <div
                      className="mono"
                      style={{
                        marginTop: 8,
                        paddingLeft: 24,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        fontSize: 12,
                        color: "var(--ink-3)",
                      }}
                    >
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {lastStep.tool}: {lastStep.arg}
                      </span>
                      <span style={{ flexShrink: 0 }}>
                        {formatDuration(t.durationMs)}
                      </span>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 1B: IN-PANEL THREAD CHAT */}
      {tab === "hilos" && activeThread && (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <div className="thread-chat-subbar">
            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
              <button
                type="button"
                className="btn-ghost"
                title="Volver a la lista de hilos"
                onClick={onCloseThread}
                style={{
                  width: 28,
                  height: 28,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  color: "var(--ink-1)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {activeThread.title}
              </span>
              <StatusIcon
                status={
                  activeThread.status === "done" && !activeThreadHasRun
                    ? "idle"
                    : activeThread.status
                }
              />
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              {activeThread.status === "running" && (
                <button
                  type="button"
                  className="btn-ghost"
                  style={{
                    fontSize: 11.5,
                    padding: "3px 8px",
                    color: "var(--sig-err)",
                  }}
                  onClick={() => onCancelThread(activeThread.id)}
                >
                  Detener
                </button>
              )}
              <span
                className="mono"
                style={{
                  fontSize: 12,
                  color: "var(--ink-3)",
                  maxWidth: 110,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {activeThread.branch}
              </span>
            </div>
          </div>

          {mission ? (
            <button className="missions-link" onClick={() => onMissions({ id: mission.id })}>
              Ver misión <span>{mission.title}</span><span aria-hidden>›</span>
            </button>
          ) : activeThread.status === "done" && activeThreadHasRun && activeThread.chat.some(c => c.role === "assistant") && (
            <button className="missions-link" onClick={() => onMissions({ source: activeThread })}>
              Revisión cruzada <span>Elegir modelos</span><span aria-hidden>›</span>
            </button>
          )}
          <div ref={threadScrollRef} className="thread-chat-scroll">
            {activeThread.chat.map((entry) => {
              if (entry.role === "step" && entry.stepId) {
                const step = activeThreadStepsById.get(entry.stepId);
                if (!step) return null;
                const isOpen = Boolean(expandedSteps[step.id]);
                return (
                  <div key={entry.id} className="msg-enter">
                    <button
                      type="button"
                      className="soft-surface step-card"
                      onClick={() =>
                        setExpandedSteps((prev) => ({
                          ...prev,
                          [step.id]: !prev[step.id],
                        }))
                      }
                    >
                      <span
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          minWidth: 0,
                          fontSize: 12,
                        }}
                      >
                        <StatusIcon status={step.status} />
                        <span
                          className="mono"
                          style={{
                            fontWeight: 500,
                            color: "var(--ink-2)",
                            flexShrink: 0,
                          }}
                        >
                          {step.tool}
                        </span>
                        <span
                          className="mono"
                          style={{
                            color: "var(--ink-3)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {step.arg}
                        </span>
                      </span>

                      {(step.diffAdd !== undefined ||
                        step.diffDel !== undefined) && (
                        <span className="mono" style={{ fontSize: 12, flexShrink: 0 }}>
                          <span style={{ color: "var(--sig-ok)" }}>
                            +{step.diffAdd ?? 0}
                          </span>{" "}
                          <span style={{ color: "var(--sig-err)" }}>
                            -{step.diffDel ?? 0}
                          </span>
                        </span>
                      )}
                    </button>

                    {isOpen && step.output && (
                      <div className="step-output mono">{step.output}</div>
                    )}
                  </div>
                );
              }

              if (entry.role === "user") {
                return (
                  <div
                    key={entry.id}
                    className="user-bubble msg-enter"
                    style={{ fontSize: 13.5, maxWidth: "85%", padding: "8px 14px" }}
                  >
                    {entry.text}
                  </div>
                );
              }

              const skipEnterAnim = streamedThreadChatIdsRef.current.has(entry.id);
              return (
                <div
                  key={entry.id}
                  className={skipEnterAnim ? "prose-text" : "prose-text msg-enter"}
                  style={{ fontSize: 13.5 }}
                >
                  <RichText text={entry.text} />
                </div>
              );
            })}

            {activeThreadStream && (
              <div className="prose-text msg-enter" style={{ fontSize: 13.5 }}>
                <StreamingText text={activeThreadStream} />
              </div>
            )}

            {activeThread.prNumber !== null && (
              <div style={{ display: "flex", justifyContent: "center", paddingTop: 4 }}>
                <span
                  className="mono"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--hairline)",
                    borderRadius: 999,
                    padding: "4px 12px",
                    fontSize: 12,
                    color: "var(--ink-2)",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  PR #{activeThread.prNumber}
                </span>
              </div>
            )}
          </div>

          {/* Approval or Resolved Banner */}
          <div style={{ padding: "0 16px 8px", flexShrink: 0 }}>
            {activeThread.status === "approval" && activeThread.pendingCmd && (
              <div className="banner-box" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-1)" }}>
                  Permiso requerido en este hilo
                </div>
                <div className="mono" style={{ fontSize: 12, color: "var(--ink-3)", wordBreak: "break-all" }}>
                  $ {activeThread.pendingCmd}
                </div>
                <div style={{ display: "flex", gap: 8, paddingTop: 2 }}>
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ padding: "6px 12px" }}
                    onClick={() => onApproveThread(activeThread.id)}
                  >
                    Permitir
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ fontSize: 12, padding: "6px 10px" }}
                    onClick={() => onRejectThread(activeThread.id)}
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            )}

            {!mission && ((activeThread.status === "done" && activeThreadHasRun) ||
              activeThread.status === "cancelled") && (
              <div
                className="banner-box"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      fontSize: 12,
                      fontWeight: 500,
                    }}
                  >
                    <StatusIcon
                status={
                  activeThread.status === "done" && !activeThreadHasRun
                    ? "idle"
                    : activeThread.status
                }
              />
                    <span>
                      {activeThread.status === "cancelled"
                        ? "Este hilo fue detenido."
                        : "Este hilo está resuelto."}
                    </span>
                  </div>
                  <p style={{ margin: "2px 0 0", fontSize: 12, color: "var(--ink-3)" }}>
                    Envía un mensaje y se volverá a abrir.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-outline"
                  style={{ padding: "5px 10px", flexShrink: 0 }}
                  onClick={() => {
                    onUpdateThreadConfig(activeThread.id, { status: "running" });
                    replyInputRef.current?.focus();
                  }}
                >
                  Reabrir
                </button>
              </div>
            )}
          </div>

          {/* Dedicated Right-Panel Thread Composer */}
          {!mission && <div style={{ padding: "4px 16px 14px", flexShrink: 0, display: "flex", flexDirection: "column", gap: 8 }}>
            {activeThreadQueuedItems.length > 0 && (
              <div className="queue-tray msg-enter">
                <div className="queue-tray-head mono">
                  <span>En cola ({activeThreadQueuedItems.length})</span>
                </div>
                {activeThreadQueuedItems.map((q) => (
                  <div key={q.id} className="queue-tray-item">
                    <span className="queue-tray-text">{q.text}</span>
                    <button
                      type="button"
                      className="btn-ghost"
                      title="Quitar de la cola"
                      style={{
                        padding: "2px 6px",
                        fontSize: 11,
                        color: "var(--ink-3)",
                        flexShrink: 0,
                      }}
                      onClick={() =>
                        onCancelQueuedThreadMessage(activeThread.id, q.id)
                      }
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}

            <form onSubmit={handleReplySubmit} className="composer-box composer-rect">
              <input
                ref={replyInputRef}
                type="text"
                className="composer-input"
                value={replyInput}
                onChange={(e) => setReplyInput(e.target.value)}
                placeholder={
                  activeThread.status === "running"
                    ? "Encolar siguiente mensaje..."
                    : "Responder en el hilo"
                }
              />
              <button
                type="submit"
                aria-label="Responder en el hilo"
                className="btn-ghost send-circle"
                style={{ color: "var(--ink-1)" }}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <line x1="12" y1="19" x2="12" y2="5" />
                  <polyline points="5 12 12 5 19 12" />
                </svg>
              </button>
            </form>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                padding: "0 4px",
              }}
            >
              <span className="mono" style={{ fontSize: 12, color: "var(--ink-3)" }}>
                {activeThreadQueued > 0
                  ? `en cola: ${activeThreadQueued}`
                  : activeThread.sessionId
                    ? `--resume ${activeThread.sessionId.slice(0, 10)}`
                    : "nueva sesión"}
              </span>

              <PickerStrip
                provider={activeThread.provider}
                model={activeThread.model}
                effort={activeThread.effort}
                catalogs={models}
                onRefreshModels={onRefreshModels}
                onChange={(next) =>
                  onUpdateThreadConfig(activeThread.id, next)
                }
              />
            </div>
          </div>}
        </div>
      )}

      {/* TAB 2: PERSONAL INBOX, DOMAIN GOALS & SCHEDULES */}
      {tab === "objetivos" && (
        <div
          style={{
            flex: 1,
            overflowY: "auto",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 18,
          }}
        >
          {/* Personal Inbox Tasks */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "0 4px",
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-2)" }}>
                Inbox de pendientes ({openTasks.length})
              </span>
              {doneTasks.length > 0 && (
                <button
                  type="button"
                  className="btn-ghost mono"
                  style={{ fontSize: 11, padding: "2px 6px" }}
                  onClick={() => setShowDoneTasks((v) => !v)}
                >
                  {showDoneTasks
                    ? "Ocultar hechos"
                    : `Hechos (${doneTasks.length})`}
                </button>
              )}
            </div>

            {openTasks.length === 0 ? (
              <div
                className="soft-surface"
                style={{ padding: 11, fontSize: 12, color: "var(--ink-3)" }}
              >
                Sin pendientes abiertos. Anotá uno abajo o decile al chat{" "}
                <em>"anotame pagar el seguro el viernes"</em>.
              </div>
            ) : (
              openTasks.map((tk) => {
                const isOverdue =
                  Boolean(tk.dueAt) && Date.parse(tk.dueAt!) < Date.now();
                return (
                  <div key={tk.id} className="banner-box task-row">
                    <button
                      type="button"
                      className="task-check"
                      title="Marcar completado"
                      onClick={() => void onUpdateTask(tk.id, { status: "done" })}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 12.5,
                          fontWeight: 500,
                          color: "var(--ink-1)",
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          flexWrap: "wrap",
                        }}
                      >
                        {tk.priority === "high" && (
                          <span
                            title="Prioridad alta"
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: 999,
                              background: "var(--sig-err)",
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <span>{tk.title}</span>
                      </div>
                      <div
                        className="mono"
                        style={{
                          fontSize: 11,
                          color: isOverdue ? "var(--sig-err)" : "var(--ink-3)",
                          marginTop: 2,
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          flexWrap: "wrap",
                        }}
                      >
                        <span className="domain-pill">
                          {lifeDomainLabel(tk.domain)}
                        </span>
                        {(preferences?.enabled || preferences?.items.some(
                          (i) => i.status === "active" && i.key === `priority.${tk.domain}`,
                        )) && (
                          <select
                            aria-label={`Prioridad de ${tk.title}`}
                            value={tk.priority}
                            style={{
                              font: "inherit",
                              color: "var(--ink-2)",
                              background: "var(--bg-elevated)",
                              border: 0,
                            }}
                            onChange={(e) =>
                              void onUpdateTask(tk.id, { priority: e.target.value as TaskPriority })
                            }
                          >
                            {Object.entries(priorityOptions).map(([value, label]) => (
                              <option key={value} value={value}>{label}</option>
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
                      className="btn-ghost"
                      title="Eliminar pendiente"
                      style={{ fontSize: 11, padding: "2px 6px", color: "var(--ink-3)" }}
                      onClick={() => void onDeleteTask(tk.id)}
                    >
                      ✕
                    </button>
                  </div>
                );
              })
            )}

            {showDoneTasks && doneTasks.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {doneTasks.slice(0, 8).map((tk) => (
                  <div
                    key={tk.id}
                    className="soft-surface task-row"
                    style={{ opacity: 0.65, padding: "7px 10px" }}
                  >
                    <button
                      type="button"
                      className="task-check is-done"
                      title="Reabrir"
                      onClick={() => void onUpdateTask(tk.id, { status: "open" })}
                    >
                      ✓
                    </button>
                    <span
                      style={{
                        flex: 1,
                        fontSize: 12,
                        textDecoration: "line-through",
                        color: "var(--ink-2)",
                      }}
                    >
                      {tk.title}
                    </span>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ fontSize: 11, padding: "2px 5px", color: "var(--ink-3)" }}
                      onClick={() => void onDeleteTask(tk.id)}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}

            <form
              onSubmit={(e) => void handleAddTask(e)}
              style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 2 }}
            >
              <input
                type="text"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                placeholder="Nuevo pendiente (ej. Llamar al médico, pagar expensas)"
                style={{
                  width: "100%",
                  fontSize: 12,
                  padding: "7px 10px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--hairline-strong)",
                  outline: "none",
                }}
              />
              <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                <select
                  value={taskDomain}
                  onChange={(e) => setTaskDomain(e.target.value as LifeDomain)}
                  style={{
                    fontSize: 11.5,
                    padding: "6px 7px",
                    borderRadius: 8,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--hairline)",
                    color: "var(--ink-2)",
                  }}
                >
                  {LIFE_DOMAINS.map((d) => (
                    <option key={d} value={d}>
                      {lifeDomainLabel(d)}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Prioridad del nuevo pendiente"
                  value={taskPriority}
                  onChange={(e) => setTaskPriority(e.target.value as TaskPriority | "")}
                  style={{
                    fontSize: 11.5,
                    padding: "6px 7px",
                    borderRadius: 8,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--hairline)",
                    color: "var(--ink-2)",
                  }}
                >
                  <option value="">
                    {preferredPriority
                      ? `Preferida · ${preferenceValue(preferredPriority.key, preferredPriority.value)}`
                      : preferences?.enabled ? "Predeterminada · Normal" : "Normal"}
                  </option>
                  {(preferredPriority || preferences?.enabled || taskPriority === "normal") && (
                    <option value="normal">Normal</option>
                  )}
                  <option value="high">Alta</option>
                  <option value="low">Baja</option>
                </select>
                <input
                  type="text"
                  className="mono"
                  value={taskDue}
                  onChange={(e) => setTaskDue(e.target.value)}
                  placeholder="+2h o YYYY-MM-DD"
                  style={{
                    flex: 1,
                    minWidth: 96,
                    fontSize: 11.5,
                    padding: "6px 8px",
                    borderRadius: 8,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--hairline)",
                    outline: "none",
                  }}
                />
                <button
                  type="submit"
                  className="btn-outline"
                  style={{ padding: "6px 10px" }}
                >
                  Anotar
                </button>
              </div>
            </form>
          </div>

          {/* Persistent Goals by Life Domain */}
          <div
            style={{
              borderTop: "1px solid var(--hairline)",
              paddingTop: 14,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-2)", padding: "0 4px" }}>
              Objetivos persistentes ({goals.length})
            </div>

            {goals.length === 0 ? (
              <div className="soft-surface" style={{ padding: 12, fontSize: 12, color: "var(--ink-3)" }}>
                Define metas continuas por área (salud, finanzas, personal o dev) para que el agente haga seguimiento periódico.
              </div>
            ) : (
              goals.map((g) => (
                <div
                  key={g.id}
                  className="banner-box"
                  style={{ display: "flex", flexDirection: "column", gap: 6 }}
                >
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-1)" }}>
                        {g.title}
                      </div>
                      <div
                        className="mono"
                        style={{
                          fontSize: 11,
                          color: "var(--ink-3)",
                          marginTop: 3,
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          flexWrap: "wrap",
                        }}
                      >
                        <span className="domain-pill">
                          {lifeDomainLabel(g.domain)}
                        </span>
                        <span>
                          {g.status} · {cadenceLabel(g.cadenceMinutes)}
                          {g.repo ? ` · ${g.repo}` : ""}
                        </span>
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn-outline"
                        disabled={runningGoalId === g.id}
                        style={{ fontSize: 11, padding: "3px 7px" }}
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
                      {g.status === "active" && <button type="button" className="btn-outline"
                        style={{fontSize:11,padding:"3px 7px"}} onClick={() => onMissions({goal:g})}>
                        Misión
                      </button>}
                      <button
                        type="button"
                        className="btn-ghost"
                        title={g.status === "active" ? "Pausar objetivo" : "Activar objetivo"}
                        style={{ fontSize: 11, padding: "3px 6px" }}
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
                          className="btn-ghost"
                          title="Marcar completado"
                          style={{ fontSize: 11, padding: "3px 6px", color: "var(--sig-ok)" }}
                          onClick={() =>
                            void onUpdateGoal(g.id, { status: "completed" })
                          }
                        >
                          ✓
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-ghost"
                        title="Eliminar objetivo"
                        style={{ fontSize: 11, padding: "3px 6px", color: "var(--ink-3)" }}
                        onClick={() => void onDeleteGoal(g.id)}
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                  {g.successCriteria && (
                    <div style={{ fontSize: 12, color: "var(--ink-2)" }}>
                      Meta: {g.successCriteria}
                    </div>
                  )}
                  {g.progressNote && (
                    <div style={{ fontSize: 12, color: "var(--ink-3)" }}>
                      Avance: {g.progressNote}
                    </div>
                  )}
                </div>
              ))
            )}

            <form
              onSubmit={(e) => void handleAddGoal(e)}
              style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}
            >
              <input
                type="text"
                value={goalTitle}
                onChange={(e) => setGoalTitle(e.target.value)}
                placeholder="Nuevo objetivo (ej. Entrenar 4 veces/semana, cerrar balance)"
                style={{
                  width: "100%",
                  fontSize: 12,
                  padding: "7px 10px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--hairline-strong)",
                  outline: "none",
                }}
              />
              <input
                type="text"
                value={goalCriteria}
                onChange={(e) => setGoalCriteria(e.target.value)}
                placeholder="Criterio de éxito (opcional)"
                style={{
                  width: "100%",
                  fontSize: 12,
                  padding: "7px 10px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--hairline)",
                  outline: "none",
                }}
              />
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <select
                  value={goalDomain}
                  onChange={(e) => setGoalDomain(e.target.value as LifeDomain)}
                  style={{
                    fontSize: 12,
                    padding: "7px 8px",
                    borderRadius: 8,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--hairline)",
                    color: "var(--ink-2)",
                  }}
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
                    className="mono"
                    value={goalRepo}
                    onChange={(e) => setGoalRepo(e.target.value)}
                    placeholder="owner/repo (opc.)"
                    style={{
                      flex: 1,
                      minWidth: 100,
                      fontSize: 12,
                      padding: "7px 10px",
                      borderRadius: 8,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--hairline)",
                      outline: "none",
                    }}
                  />
                )}
                <select
                  value={goalCadence}
                  onChange={(e) => setGoalCadence(Number(e.target.value))}
                  style={{
                    fontSize: 12,
                    padding: "7px 8px",
                    borderRadius: 8,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--hairline)",
                    color: "var(--ink-2)",
                  }}
                >
                  <option value={0}>Manual</option>
                  <option value={60}>Cada 1h</option>
                  <option value={360}>Cada 6h</option>
                  <option value={1440}>Diario</option>
                </select>
                <button type="submit" className="btn-outline" style={{ padding: "7px 10px", marginLeft: "auto" }}>
                  Crear
                </button>
              </div>
            </form>
          </div>

          {/* Schedules (Crons & Self-scheduled follow-ups) */}
          <div
            style={{
              borderTop: "1px solid var(--hairline)",
              paddingTop: 14,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-2)", padding: "0 4px" }}>
              Schedules y follow-ups ({schedules.length})
            </div>

            {schedules.map((s) => (
              <div
                key={s.id}
                className="soft-surface"
                style={{
                  padding: "9px 11px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                  opacity: s.enabled ? 1 : 0.6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-1)" }}>
                    {s.title}
                  </span>
                  <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ fontSize: 11, padding: "2px 6px" }}
                      onClick={() => void onRunSchedule(s.id)}
                    >
                      Ejecutar
                    </button>
                    <button
                      type="button"
                      className="btn-ghost mono"
                      style={{ fontSize: 11, padding: "2px 6px" }}
                      onClick={() => void onToggleSchedule(s.id, !s.enabled)}
                    >
                      {s.enabled ? "On" : "Off"}
                    </button>
                    {s.createdBy !== "system" && (
                      <button
                        type="button"
                        className="btn-ghost"
                        style={{ fontSize: 11, padding: "2px 5px", color: "var(--ink-3)" }}
                        onClick={() => void onDeleteSchedule(s.id)}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
                <div className="mono" style={{ fontSize: 11, color: "var(--ink-3)" }}>
                  {s.action === "inbox_task" ? "Crear en el Inbox" : s.createdBy} · {s.cronExpr ? s.cronExpr : "una vez"} · próx: {formatShortTime(s.nextRunAt)}
                </div>
              </div>
            ))}

            <form
              onSubmit={(e) => void handleAddSchedule(e)}
              style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}
            >
              <input
                type="text"
                value={schTitle}
                onChange={(e) => setSchTitle(e.target.value)}
                placeholder="Título del schedule (ej. Resumen matutino)"
                style={{
                  width: "100%",
                  fontSize: 12,
                  padding: "7px 10px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--hairline-strong)",
                  outline: "none",
                }}
              />
              <input
                type="text"
                value={schPrompt}
                onChange={(e) => setSchPrompt(e.target.value)}
                placeholder="Qué debe hacer o revisar el agente"
                style={{
                  width: "100%",
                  fontSize: 12,
                  padding: "7px 10px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--hairline)",
                  outline: "none",
                }}
              />
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="text"
                  className="mono"
                  value={schWhen}
                  onChange={(e) => setSchWhen(e.target.value)}
                  placeholder="Cron (0 9 * * *) o delay (+30m)"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 12,
                    padding: "7px 10px",
                    borderRadius: 8,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--hairline)",
                    outline: "none",
                  }}
                />
                <button type="submit" className="btn-outline" style={{ padding: "7px 10px" }}>
                  Agendar
                </button>
              </div>
              {schError && (
                <span style={{ fontSize: 11.5, color: "var(--sig-err)" }}>
                  {schError}
                </span>
              )}
            </form>
          </div>
        </div>
      )}

      {/* TAB 3: MEMORIA MARKDOWN & DREAMING */}
      {tab === "memoria" && (
        <div
          style={{
            flex: 1,
            overflowY: "auto",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {preferences && (
            <Suspense fallback={null}>
              <PreferencesPane state={preferences} />
            </Suspense>
          )}
          {/* Dreaming status & manual trigger */}
          <div
            className="soft-surface"
            style={{
              padding: "10px 12px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-1)" }}>
                Dreaming · consolidación
              </div>
              <div className="mono" style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 2 }}>
                {runtime.pendingMemorySignals} señales · últ: {formatShortTime(runtime.lastDreamAt)}
              </div>
            </div>
            <button
              type="button"
              className="btn-outline"
              disabled={runtime.dreamingActive}
              style={{ padding: "5px 10px", flexShrink: 0 }}
              onClick={() => void handleDreamNow()}
            >
              {runtime.dreamingActive ? "Consolidando…" : "Dreaming"}
            </button>
          </div>

          {dreamNotice && (
            <div style={{ fontSize: 12, color: "var(--sig-ok)", padding: "0 4px" }}>
              {dreamNotice}
            </div>
          )}

          {/* File pills */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
            {memory.map((f) => {
              const active = f.name === activeMemFile;
              return (
                <button
                  key={f.name}
                  type="button"
                  className="btn-ghost mono"
                  style={{
                    fontSize: 11.5,
                    padding: "4px 8px",
                    background: active ? "var(--bg-active)" : "transparent",
                    color: active ? "var(--ink-1)" : "var(--ink-3)",
                    fontWeight: active ? 500 : 400,
                  }}
                  onClick={() => {
                    setActiveMemFile(f.name);
                    setMemDraft(f.content);
                    setMemDirty(false);
                  }}
                >
                  {f.name}
                </button>
              );
            })}
          </div>

          {currentMemObj && (
            <>
              <div style={{ fontSize: 12, color: "var(--ink-3)", padding: "0 2px" }}>
                {currentMemObj.description}
              </div>

              <textarea
                className="memory-editor"
                value={memDraft}
                onChange={(e) => {
                  setMemDraft(e.target.value);
                  setMemDirty(true);
                }}
              />

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <span className="mono" style={{ fontSize: 11, color: "var(--ink-3)" }}>
                  {memSavedNotice
                    ? "Guardado ✓"
                    : memDirty
                      ? "Cambios sin guardar"
                      : `Act: ${formatShortTime(currentMemObj.updatedAt)}`}
                </span>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={!memDirty}
                  style={{
                    padding: "6px 12px",
                    opacity: memDirty ? 1 : 0.45,
                  }}
                  onClick={() => void handleSaveMem()}
                >
                  Guardar
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 4: CONTEXTO (CONNECTORS, MCP BRIDGE, REPOS, CLIS, TRACES) */}
      {tab === "contexto" && (
        <div
          style={{
            flex: 1,
            overflowY: "auto",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 18,
          }}
        >
          {/* Personal Connectors: Google Calendar & Gmail */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
                padding: "0 4px",
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-2)" }}>
                Conectores personales
              </span>
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  type="button"
                  className="btn-outline"
                  disabled={runningBriefing}
                  style={{ fontSize: 11, padding: "3px 8px" }}
                  onClick={async () => {
                    setRunningBriefing(true);
                    try {
                      await onRunBriefingNow();
                    } finally {
                      setTimeout(() => setRunningBriefing(false), 600);
                    }
                  }}
                >
                  {runningBriefing ? "Generando…" : "Briefing"}
                </button>
                <button
                  type="button"
                  className="btn-ghost mono"
                  disabled={syncingConnId !== null}
                  style={{ fontSize: 11, padding: "3px 7px" }}
                  onClick={async () => {
                    setSyncingConnId("all");
                    try {
                      await onSyncAllConnectors();
                    } finally {
                      setSyncingConnId(null);
                    }
                  }}
                >
                  {syncingConnId === "all" ? "Sync…" : "Sincronizar"}
                </button>
              </div>
            </div>

            {connectors.map((c) => {
              const dotColor =
                !c.enabled
                  ? "var(--ink-3)"
                  : c.status === "ok"
                    ? "var(--sig-ok)"
                    : c.status === "syncing" || c.status === "warn"
                      ? "var(--sig-warn)"
                      : "var(--sig-err)";
              const isBusy = syncingConnId === c.id || c.status === "syncing";
              return (
                <div
                  key={c.id}
                  className="banner-box"
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    opacity: c.enabled ? 1 : 0.65,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 999,
                          background: dotColor,
                          flexShrink: 0,
                        }}
                      />
                      <div style={{ minWidth: 0 }}>
                        <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-1)" }}>
                          {c.name}
                        </span>
                        {c.config.accountHint && (
                          <div
                            className="mono"
                            style={{
                              fontSize: 10.5,
                              color: "var(--ink-3)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {c.config.accountHint}
                          </div>
                        )}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      <button
                        type="button"
                        className="btn-ghost mono"
                        disabled={!c.enabled || isBusy}
                        style={{ fontSize: 11, padding: "2px 6px" }}
                        onClick={async () => {
                          setSyncingConnId(c.id);
                          try {
                            await onSyncConnector(c.id);
                          } finally {
                            setSyncingConnId(null);
                          }
                        }}
                      >
                        {isBusy ? "…" : "↻"}
                      </button>
                      <button
                        type="button"
                        className="btn-ghost mono"
                        style={{ fontSize: 11, padding: "2px 6px" }}
                        onClick={() =>
                          void onUpdateConnector(c.id, { enabled: !c.enabled })
                        }
                      >
                        {c.enabled ? "On" : "Off"}
                      </button>
                    </div>
                  </div>

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                      fontSize: 11.5,
                      color: "var(--ink-3)",
                    }}
                  >
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {c.summary}
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                      <select
                        value={c.syncIntervalMs}
                        title="Frecuencia de revisión automática"
                        aria-label={`Frecuencia de revisión de ${c.name}`}
                        onChange={(e) =>
                          void onUpdateConnector(c.id, {
                            syncIntervalMs: Number(e.target.value),
                          })
                        }
                        className="mono"
                        style={{
                          fontSize: 10.5,
                          padding: "1px 5px",
                          borderRadius: 6,
                          border: "1px solid var(--hairline)",
                          background: "var(--bg-soft)",
                          color: "var(--ink-2)",
                        }}
                      >
                        <option value={900_000}>15m</option>
                        <option value={1_800_000}>30m</option>
                        <option value={3_600_000}>1h</option>
                        <option value={7_200_000}>2h</option>
                      </select>
                      <span className="domain-pill mono">agy</span>
                    </div>
                  </div>

                  {c.id === "gmail" && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <button
                        type="button"
                        className="btn-ghost mono"
                        style={{
                          fontSize: 10.5,
                          padding: "1px 4px",
                          alignSelf: "flex-start",
                          color: "var(--ink-3)",
                        }}
                        onClick={() => {
                          setGmailQueryDraft(
                            c.config.gmailQuery ??
                              "is:unread newer_than:3d -category:promotions -category:social",
                          );
                          setShowGmailQuery((v) => !v);
                        }}
                      >
                        {showGmailQuery ? "Ocultar filtro" : "Filtro de búsqueda ▾"}
                      </button>
                      {showGmailQuery && (
                        <div style={{ display: "flex", gap: 4 }}>
                          <input
                            type="text"
                            className="mono"
                            value={
                              gmailQueryDraft ??
                              c.config.gmailQuery ??
                              "is:unread newer_than:3d -category:promotions -category:social"
                            }
                            onChange={(e) => setGmailQueryDraft(e.target.value)}
                            placeholder="is:unread"
                            style={{
                              flex: 1,
                              minWidth: 0,
                              fontSize: 11,
                              padding: "5px 8px",
                              borderRadius: 6,
                              border: "1px solid var(--hairline)",
                              outline: "none",
                            }}
                          />
                          <button
                            type="button"
                            className="btn-outline"
                            style={{ fontSize: 11, padding: "4px 8px" }}
                            onClick={async () => {
                              await onUpdateConnector("gmail", {
                                config: {
                                  gmailQuery:
                                    gmailQueryDraft?.trim() || "is:unread",
                                },
                              });
                              setShowGmailQuery(false);
                            }}
                          >
                            Guardar
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {c.lastError && (
                    <div className="mono" style={{ fontSize: 10.5, color: "var(--sig-err)" }}>
                      {c.lastError}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Live Calendar & Gmail previews */}
            {personalContext.calendar.events.length > 0 && (
              <div className="soft-surface" style={{ padding: "9px 11px", display: "flex", flexDirection: "column", gap: 5 }}>
                <div className="mono" style={{ fontSize: 11, color: "var(--ink-3)" }}>
                  Agenda próxima ({personalContext.calendar.events.length})
                </div>
                {personalContext.calendar.events.slice(0, 4).map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    className="btn-ghost"
                    style={{
                      textAlign: "left",
                      padding: "4px 6px",
                      fontSize: 12,
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                    onClick={() =>
                      onAskPrompt(`Dame detalles y preparación para el evento "${ev.title}" (${ev.start}).`)
                    }
                  >
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--ink-1)" }}>
                      {ev.title}
                    </span>
                    <span className="mono" style={{ fontSize: 11, color: "var(--ink-3)", flexShrink: 0 }}>
                      {ev.allDay ? ev.start.slice(5, 10) : formatShortTime(ev.start)}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {personalContext.gmail.messages.length > 0 && (
              <div className="soft-surface" style={{ padding: "9px 11px", display: "flex", flexDirection: "column", gap: 5 }}>
                <div className="mono" style={{ fontSize: 11, color: "var(--ink-3)" }}>
                  Gmail destacado ({personalContext.gmail.unreadCount} sin leer)
                </div>
                {personalContext.gmail.messages.slice(0, 4).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className="btn-ghost"
                    style={{
                      textAlign: "left",
                      padding: "4px 6px",
                      fontSize: 12,
                      display: "flex",
                      flexDirection: "column",
                      gap: 1,
                    }}
                    onClick={() =>
                      onAskPrompt(
                        `Resumí el correo de ${m.from} con asunto "${m.subject}" y decime si conviene crear un borrador o pasarlo al Inbox.`,
                      )
                    }
                  >
                    <span style={{ color: "var(--ink-1)", fontWeight: m.needsReply ? 500 : 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", width: "100%" }}>
                      {m.subject}
                    </span>
                    <span className="mono" style={{ fontSize: 10.5, color: "var(--ink-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", width: "100%" }}>
                      {m.from}
                      {m.needsReply ? " · responder" : ""}
                    </span>
                    {m.reason && (
                      <span style={{ fontSize: 11, color: "var(--ink-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", width: "100%" }}>
                        {m.reason}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* MCP Bridge Servers */}
          <div
            style={{
              borderTop: "1px solid var(--hairline)",
              paddingTop: 14,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
                padding: "0 4px",
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-2)" }}>
                MCPs de agy ({mcpServers.length})
              </span>
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  type="button"
                  className="btn-ghost mono"
                  disabled={syncingAgyMcp}
                  style={{ fontSize: 11, padding: "2px 6px" }}
                  onClick={() => void handleSyncAgyMcp()}
                >
                  {syncingAgyMcp ? "Sincronizando…" : "Sincronizar agy"}
                </button>
                <button
                  type="button"
                  className="btn-outline"
                  style={{ fontSize: 11, padding: "2px 7px" }}
                  onClick={() => setShowAddMcp((v) => !v)}
                >
                  {showAddMcp ? "Cerrar" : "+ MCP"}
                </button>
              </div>
            </div>

            {discoveredMcp.length > 0 && (
              <div className="soft-surface" style={{ padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="mono" style={{ fontSize: 10.5, color: "var(--ink-3)" }}>
                  MCPs detectados en esta PC
                </div>
                {discoveredMcp.map((d) => (
                  <div
                    key={`${d.source}-${d.name}`}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      fontSize: 12,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <span style={{ fontWeight: 500, color: "var(--ink-1)" }}>{d.name}</span>{" "}
                      <span className="mono" style={{ fontSize: 10.5, color: "var(--ink-3)" }}>
                        ({d.transport})
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn-outline"
                      disabled={d.alreadyImported}
                      style={{ fontSize: 11, padding: "3px 8px", flexShrink: 0 }}
                      onClick={async () => {
                        await onImportMcpServer(d);
                        setDiscoveredMcp((prev) =>
                          prev.map((x) =>
                            x.name === d.name ? { ...x, alreadyImported: true } : x,
                          ),
                        );
                      }}
                    >
                      {d.alreadyImported ? "Importado ✓" : "Importar"}
                    </button>
                  </div>
                ))}
              </div>
            )}

            {showAddMcp && (
              <form
                onSubmit={(e) => void handleAddMcp(e)}
                className="soft-surface"
                style={{ padding: 10, display: "flex", flexDirection: "column", gap: 6 }}
              >
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    type="text"
                    value={mcpName}
                    onChange={(e) => setMcpName(e.target.value)}
                    placeholder="Nombre (ej. rutina)"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontSize: 12,
                      padding: "6px 8px",
                      borderRadius: 7,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--hairline-strong)",
                      outline: "none",
                    }}
                  />
                  <select
                    value={mcpTransport}
                    onChange={(e) => setMcpTransport(e.target.value as McpTransport)}
                    className="mono"
                    style={{
                      fontSize: 11.5,
                      padding: "6px 7px",
                      borderRadius: 7,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--hairline)",
                    }}
                  >
                    <option value="http">HTTP</option>
                    <option value="stdio">stdio</option>
                  </select>
                </div>
                {mcpTransport === "http" ? (
                  <input
                    type="text"
                    className="mono"
                    value={mcpUrl}
                    onChange={(e) => setMcpUrl(e.target.value)}
                    placeholder="https://servidor.ejemplo/mcp"
                    style={{
                      width: "100%",
                      fontSize: 11.5,
                      padding: "6px 8px",
                      borderRadius: 7,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--hairline)",
                      outline: "none",
                    }}
                  />
                ) : (
                  <input
                    type="text"
                    className="mono"
                    value={mcpCmd}
                    onChange={(e) => setMcpCmd(e.target.value)}
                    placeholder="npx -y @modelcontextprotocol/server-..."
                    style={{
                      width: "100%",
                      fontSize: 11.5,
                      padding: "6px 8px",
                      borderRadius: 7,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--hairline)",
                      outline: "none",
                    }}
                  />
                )}
                <button type="submit" className="btn-primary" style={{ padding: "6px 10px", alignSelf: "flex-end" }}>
                  Conectar MCP
                </button>
              </form>
            )}

            {mcpServers.length === 0 ? (
              <div className="soft-surface" style={{ padding: 11, fontSize: 12, color: "var(--ink-3)" }}>
                Sin MCPs cargados todavía. Tocá <strong>Sincronizar agy</strong> para traer tus MCPs habilitados de agy o sumá uno con <strong>+ MCP</strong>.
              </div>
            ) : (
              mcpServers.map((s) => {
                const isOpen = expandedMcpId === s.id;
                const dot =
                  !s.enabled
                    ? "var(--ink-3)"
                    : s.status === "ok"
                      ? "var(--sig-ok)"
                      : s.status === "syncing"
                        ? "var(--sig-warn)"
                        : "var(--sig-err)";
                return (
                  <div key={s.id} className="banner-box" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <button
                        type="button"
                        className="btn-ghost"
                        style={{
                          padding: "2px 4px",
                          display: "flex",
                          alignItems: "center",
                          gap: 7,
                          minWidth: 0,
                          textAlign: "left",
                        }}
                        onClick={() => setExpandedMcpId(isOpen ? null : s.id)}
                      >
                        <span style={{ width: 7, height: 7, borderRadius: 999, background: dot, flexShrink: 0 }} />
                        <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-1)" }}>{s.name}</span>
                        <span className="mono" style={{ fontSize: 11, color: "var(--ink-3)" }}>
                          {s.tools.length} tools
                        </span>
                      </button>
                      <div style={{ display: "flex", gap: 3, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn-ghost mono"
                          style={{ fontSize: 11, padding: "2px 6px" }}
                          title="Actualizar herramientas"
                          onClick={() => void onRefreshMcpServer(s.id)}
                        >
                          ↻
                        </button>
                        <button
                          type="button"
                          className="btn-ghost mono"
                          style={{ fontSize: 11, padding: "2px 6px" }}
                          onClick={() => void onUpdateMcpServer(s.id, { enabled: !s.enabled })}
                        >
                          {s.enabled ? "On" : "Off"}
                        </button>
                        <button
                          type="button"
                          className="btn-ghost"
                          style={{ fontSize: 11, padding: "2px 5px", color: "var(--ink-3)" }}
                          onClick={() => void onDeleteMcpServer(s.id)}
                        >
                          ✕
                        </button>
                      </div>
                    </div>

                    {s.lastError && (
                      <div className="mono" style={{ fontSize: 10.5, color: "var(--sig-err)" }}>
                        {s.lastError}
                      </div>
                    )}

                    {isOpen && s.tools.length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, paddingTop: 2 }}>
                        {s.tools.map((t) => (
                          <span
                            key={t.name}
                            className="domain-pill mono"
                            title={
                              t.readOnlyHint
                                ? `${t.description || t.name} (lectura automática)`
                                : `${t.description || t.name} (requiere aprobación)`
                            }
                          >
                            {t.name}
                            {!t.readOnlyHint ? "*" : ""}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* GitHub Watched Repos & PRs */}
          <div
            style={{
              borderTop: "1px solid var(--hairline)",
              paddingTop: 14,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                fontSize: 12,
                padding: "0 4px",
              }}
            >
              <span style={{ fontWeight: 500, color: "var(--ink-2)" }}>
                PRs y repos vigilados
              </span>
              <button
                type="button"
                className="btn-ghost mono"
                style={{ fontSize: 12, padding: "2px 8px" }}
                onClick={() => void handleManualScan()}
              >
                {scanning ? "Escaneando..." : "Escanear ahora"}
              </button>
            </div>

            {watched.length === 0 ? (
              <div
                className="soft-surface"
                style={{
                  padding: 14,
                  fontSize: 12,
                  color: "var(--ink-3)",
                }}
              >
                Todavía no hay repos vigilados. Agrega uno abajo en formato{" "}
                <code className="inline-code">owner/repo</code> o{" "}
                <code className="inline-code">owner/repo#18</code>.
              </div>
            ) : (
              watched.map((w) => (
                <div
                  key={w.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                  }}
                >
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      textAlign: "left",
                      padding: "8px 10px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                    onClick={() => onAskRepo(w.repo, w.prNumber)}
                  >
                    <span
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        minWidth: 0,
                      }}
                    >
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 999,
                          background: watchDotColor(w.status),
                          flexShrink: 0,
                        }}
                      />
                      <span
                        style={{
                          fontSize: 12.5,
                          color: "var(--ink-1)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {w.repo}
                      </span>
                      {w.prNumber !== null && (
                        <span className="mono" style={{ fontSize: 12, color: "var(--ink-3)" }}>
                          #{w.prNumber}
                        </span>
                      )}
                    </span>
                    <span style={{ fontSize: 12, color: "var(--ink-3)", flexShrink: 0 }}>
                      {w.note}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    title="Dejar de vigilar"
                    onClick={() => onRemoveWatched(w.id)}
                    style={{ padding: "4px 8px", fontSize: 12, color: "var(--ink-3)" }}
                  >
                    ✕
                  </button>
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={handleAddWatch}
            style={{
              borderTop: "1px solid var(--hairline)",
              paddingTop: 14,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <input
              type="text"
              className="mono"
              value={repoSpec}
              onChange={(e) => setRepoSpec(e.target.value)}
              placeholder="owner/repo o owner/repo#18"
              style={{
                width: "100%",
                fontSize: 12,
                padding: "8px 10px",
                borderRadius: 8,
                background: "var(--bg-elevated)",
                border: "1px solid var(--hairline-strong)",
                color: "var(--ink-1)",
                outline: "none",
              }}
            />
            <div style={{ display: "flex", gap: 8 }}>
              <input
                type="text"
                className="mono"
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                placeholder="Ruta local opcional (para git worktree)"
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: 12,
                  padding: "8px 10px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--hairline)",
                  color: "var(--ink-1)",
                  outline: "none",
                }}
              />
              <button
                type="submit"
                className="btn-outline"
                style={{ padding: "8px 12px", flexShrink: 0 }}
              >
                Vigilar
              </button>
            </div>
          </form>

          {/* Local CLIs */}
          <div
            style={{
              borderTop: "1px solid var(--hairline)",
              paddingTop: 14,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "0 4px",
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-2)" }}>
                CLIs locales detectadas
              </span>
              <button
                type="button"
                className="btn-ghost mono"
                disabled={refreshingModels}
                style={{ fontSize: 11.5, padding: "2px 8px" }}
                onClick={() => void handleRefreshModels()}
              >
                {refreshingModels ? "Actualizando..." : "Actualizar modelos"}
              </button>
            </div>
            <div
              className="soft-surface mono"
              style={{
                padding: 12,
                fontSize: 12,
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: "6px 12px",
              }}
            >
              {Object.entries(availableClis).map(([bin, ok]) => {
                const cat = isProviderId(bin) ? models[bin] : undefined;
                return (
                  <div
                    key={bin}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                    }}
                  >
                    <span style={{ color: "var(--ink-2)" }}>{bin}</span>
                    <span style={{ color: ok ? "var(--sig-ok)" : "var(--ink-3)" }}>
                      {ok
                        ? cat
                          ? `${cat.models.length} mod.`
                          : "listo"
                        : "no hallado"}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Observability: Recent Run Traces */}
          <div
            style={{
              borderTop: "1px solid var(--hairline)",
              paddingTop: 14,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "0 4px",
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-2)" }}>
                Trazas recientes ({traces.length})
              </span>
              <span className="mono" style={{ fontSize: 11, color: "var(--ink-3)" }}>
                hoy {formatCost(runtime.todayCostUsd)}
              </span>
            </div>

            {traces.length === 0 ? (
              <div className="soft-surface" style={{ padding: 10, fontSize: 12, color: "var(--ink-3)" }}>
                Aún no hay ejecuciones registradas.
              </div>
            ) : (
              <div
                className="soft-surface"
                style={{
                  padding: 8,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                {traces.slice(0, 15).map((tr) => (
                  <div
                    key={tr.id}
                    style={{
                      padding: "6px 8px",
                      borderRadius: 8,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--hairline)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 2,
                    }}
                  >
                    <div
                      className="mono"
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                        fontSize: 11,
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--ink-1)" }}>
                        <span
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: 999,
                            background: traceDotColor(tr.status),
                          }}
                        />
                        {tr.kind} · {tr.trigger}
                      </span>
                      <span style={{ color: "var(--ink-3)" }}>
                        {formatDuration(tr.durationMs)}
                        {tr.costUsd !== null ? ` · ${formatCost(tr.costUsd)}` : ""}
                      </span>
                    </div>
                    {(tr.provider || tr.inputTokens !== null) && (
                      <div className="mono" style={{ fontSize: 10.5, color: "var(--ink-3)" }}>
                        {tr.provider ? `${tr.provider}/${tr.model ?? ""}` : ""}
                        {tr.inputTokens !== null
                          ? ` · ${tr.inputTokens.toLocaleString()} in / ${(tr.outputTokens ?? 0).toLocaleString()} out`
                          : ""}
                      </div>
                    )}
                    {tr.summary && (
                      <div
                        style={{
                          fontSize: 11.5,
                          color: "var(--ink-2)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {cleanPreview(tr.summary)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div
              className="soft-surface mono"
              style={{
                padding: 12,
                fontSize: 12,
                color: "var(--ink-3)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Daemon</span>
                <span style={{ color: "var(--ink-2)" }}>{remote.localUrl}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Tailscale</span>
                <span style={{ color: "var(--ink-2)" }}>
                  {remote.enabled
                    ? remote.tailscaleUrl ?? "esperando IP 100.x"
                    : "solo local"}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
});
