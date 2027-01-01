import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { MissionEntry } from "./components/MissionsDialog";
import {
  createEmptyPersonalContext,
  createFallbackCatalogMap,
  type AgentGoal,
  type AgentSchedule,
  type AgentThread,
  type BotConfig,
  type BotMood,
  type ConnectorConfig,
  type ConnectorId,
  type ConnectorState,
  type ConnectorTransport,
  type DaemonEvent,
  type DaemonSnapshot,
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
  type OrchestratorMessage,
  type PersonalContextSnapshot,
  type PersonalTask,
  type PreferenceState,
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
import { OrchestratorPane } from "./components/OrchestratorPane";
import { isAndroidApp, setAndroidTheme } from "./lib/androidBridge";
import { connectDaemonStream, daemonApi } from "./lib/api";
import { sendDesktopNotification } from "./lib/notifications";
import { isTauriEnv, tauriListen } from "./lib/tauri";

const STORAGE_THEME_KEY = "agente_proactivo_theme";
const MissionsDialog = lazy(() => import("./components/MissionsDialog"));
const PlanningDialog = lazy(() => import("./components/PlanningDialog"));
const SettingsModal = lazy(() =>
  import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal })),
);
const ThreadsRail = lazy(() =>
  import("./components/ThreadsRail").then((m) => ({ default: m.ThreadsRail })),
);

const FALLBACK_CONFIG: BotConfig = {
  name: "Koda",
  finish: "obsidiana",
  theme: "dark",
  paused: false,
  provider: "claude",
  model: "opus",
  effort: "high",
  threadUseMainModel: true,
  threadProvider: "claude",
  threadModel: "opus",
  threadEffort: "high",
  pollIntervalMs: 120_000,
  maxConcurrentThreads: 3,
  dailyBudgetUsd: 0,
  tailscaleEnabled: false,
  remoteToken: "",
};

const FALLBACK_REMOTE: RemoteAccessInfo = {
  enabled: false,
  localUrl: "http://127.0.0.1:3742",
  tailscaleIp: null,
  tailscaleUrl: null,
  wsUrl: null,
  token: "",
  mobileInstallUrl: null,
  pairDeepLink: null,
  apkAvailable: false,
  apkSizeBytes: null,
  apkUpdatedAt: null,
};

const FALLBACK_RUNTIME: RuntimeState = {
  orchestratorBusy: false,
  orchestratorQueueLength: 0,
  queuedOrchestratorMessages: [],
  activeThreadIds: [],
  queuedThreadCounts: {},
  queuedThreadMessages: {},
  dreamingActive: false,
  pendingMemorySignals: 0,
  lastDreamAt: null,
  todayCostUsd: 0,
};

export function App() {
  const [connected, setConnected] = useState(false);
  const [connEpoch, setConnEpoch] = useState(0);
  const [config, setConfig] = useState<BotConfig>(FALLBACK_CONFIG);
  const [mood, setMood] = useState<BotMood>("idle");
  const [remote, setRemote] = useState<RemoteAccessInfo>(FALLBACK_REMOTE);
  const [availableClis, setAvailableClis] = useState<Record<string, boolean>>({});
  const [models, setModels] = useState<ModelCatalogMap>(() =>
    createFallbackCatalogMap(),
  );
  const [runtime, setRuntime] = useState<RuntimeState>(FALLBACK_RUNTIME);
  const [watched, setWatched] = useState<WatchedTarget[]>([]);
  const [goals, setGoals] = useState<AgentGoal[]>([]);
  const [missions, setMissions] = useState<Mission[]>([]);
  const [missionEntry, setMissionEntry] = useState<MissionEntry | null>(null);
  const syncMission = useCallback((m: Mission) => {
    setMissions((prev) => {
      const old = prev.find((row) => row.id === m.id);
      if (old && old.updatedAt > m.updatedAt) return prev;
      return [m, ...prev.filter((row) => row.id !== m.id)];
    });
  }, []);
  const [tasks, setTasks] = useState<PersonalTask[]>([]);
  const [proactivity, setProactivity] = useState<ProactivityState>();
  const [preferences, setPreferences] = useState<PreferenceState>();
  const [schedules, setSchedules] = useState<AgentSchedule[]>([]);
  const [memory, setMemory] = useState<MemoryFile[]>([]);
  const [connectors, setConnectors] = useState<ConnectorState[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerState[]>([]);
  const [personalContext, setPersonalContext] =
    useState<PersonalContextSnapshot>(() => createEmptyPersonalContext());
  const [traces, setTraces] = useState<RunTrace[]>([]);
  const [messages, setMessages] = useState<OrchestratorMessage[]>([]);
  const [threads, setThreads] = useState<AgentThread[]>([]);
  const [orchestratorStream, setOrchestratorStream] = useState("");
  const [threadStreams, setThreadStreams] = useState<Record<string, string>>({});

  const [isMobileViewport, setIsMobileViewport] = useState(
    () =>
      isAndroidApp() ||
      (typeof window !== "undefined" && window.innerWidth <= 720),
  );
  const [rightVisible, setRightVisible] = useState(
    () =>
      !(
        isAndroidApp() ||
        (typeof window !== "undefined" && window.innerWidth <= 720)
      ),
  );
  const [openThreadId, setOpenThreadId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [planningMode, setPlanningMode] = useState<"day" | "report" | null>(null);
  const [resolvedDark, setResolvedDark] = useState(() => {
    if (typeof document !== "undefined" && document.documentElement.dataset.theme) {
      return document.documentElement.dataset.theme === "dark";
    }
    return true;
  });

  const resolvedDarkRef = useRef(resolvedDark);
  resolvedDarkRef.current = resolvedDark;
  const snapshotReceivedRef = useRef(false);

  useEffect(() => {
    const mode = config.theme ?? "dark";
    const mq =
      typeof window !== "undefined" && window.matchMedia
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;

    const applyTheme = () => {
      const dark = mode === "system" ? (mq ? mq.matches : true) : mode === "dark";
      setResolvedDark(dark);
      if (typeof document !== "undefined") {
        document.documentElement.dataset.theme = dark ? "dark" : "light";
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute("content", dark ? "#111113" : "#ffffff");
      }
      if (typeof localStorage !== "undefined") {
        try {
          localStorage.setItem(STORAGE_THEME_KEY, mode);
        } catch {
          // ignore storage quota
        }
      }
      setAndroidTheme(dark);
    };

    applyTheme();
    if (mode === "system" && mq) {
      mq.addEventListener("change", applyTheme);
      return () => mq.removeEventListener("change", applyTheme);
    }
  }, [config.theme]);

  useEffect(() => {
    if (isAndroidApp()) return;
    const mq = window.matchMedia("(max-width: 720px)");
    const onChange = () => setIsMobileViewport(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const applySnapshot = useCallback((snap: DaemonSnapshot) => {
    snapshotReceivedRef.current = true;
    setConfig(snap.config);
    setMood(snap.mood);
    setRemote(snap.remote);
    setAvailableClis(snap.availableClis);
    if (snap.models) setModels(snap.models);
    if (snap.runtime) setRuntime(snap.runtime);
    setWatched(snap.watched);
    setGoals(snap.goals ?? []);
    setTasks(snap.tasks ?? []);
    setProactivity(snap.proactivity);
    setPreferences(snap.preferences);
    setMissions(snap.missions ?? []);
    setSchedules(snap.schedules ?? []);
    setMemory(snap.memory ?? []);
    setConnectors(snap.connectors ?? []);
    setMcpServers(snap.mcpServers ?? []);
    setPersonalContext(snap.personalContext ?? createEmptyPersonalContext());
    setTraces(snap.traces ?? []);
    setMessages(snap.messages);
    setThreads(snap.threads);
  }, []);

  const handleEvent = useCallback(
    (ev: DaemonEvent) => {
      switch (ev.type) {
        case "snapshot":
          applySnapshot(ev.data);
          break;
        case "config.updated":
          setConfig(ev.data);
          break;
        case "remote.updated":
          setRemote(ev.data);
          break;
        case "mood.changed":
          setMood(ev.data.mood);
          break;
        case "models.updated":
          setModels(ev.data);
          break;
        case "runtime.updated":
          setRuntime(ev.data);
          break;
        case "watched.updated":
          setWatched(ev.data);
          break;
        case "goals.updated":
          setGoals(ev.data);
          break;
        case "tasks.updated":
          setTasks(ev.data);
          break;
        case "mission.updated":
          syncMission(ev.data);
          break;
        case "proactivity.updated":
          setProactivity(ev.data);
          break;
        case "preferences.updated":
          setPreferences(ev.data);
          break;
        case "schedules.updated":
          setSchedules(ev.data);
          break;
        case "memory.updated":
          setMemory(ev.data);
          break;
        case "connectors.updated":
          setConnectors(ev.data);
          break;
        case "mcp.updated":
          setMcpServers(ev.data);
          break;
        case "personalContext.updated":
          setPersonalContext(ev.data);
          break;
        case "approvals.updated":
          break;
        case "trace.updated":
          setTraces((prev) => {
            const exists = prev.some((t) => t.id === ev.data.id);
            const next = exists
              ? prev.map((t) => (t.id === ev.data.id ? ev.data : t))
              : [ev.data, ...prev];
            return next.slice(0, 60);
          });
          break;
        case "orchestrator.message":
          if (ev.data.role === "bot") {
            setOrchestratorStream("");
            setRuntime((prev) =>
              prev.orchestratorBusy && prev.orchestratorQueueLength === 0
                ? { ...prev, orchestratorBusy: false }
                : prev,
            );
          }
          setMessages((prev) =>
            prev.some((m) => m.id === ev.data.id) ? prev : [...prev, ev.data],
          );
          break;
        case "orchestrator.message.updated":
          setMessages((prev) =>
            prev.map((m) => (m.id === ev.data.id ? ev.data : m)),
          );
          break;
        case "orchestrator.stream":
          setOrchestratorStream(ev.data.done ? "" : ev.data.text);
          break;
        case "thread.created":
          setThreads((prev) =>
            prev.some((t) => t.id === ev.data.id)
              ? prev
              : [ev.data, ...prev],
          );
          break;
        case "thread.updated":
          if (ev.data.status !== "running") {
            setThreadStreams((prev) => {
              if (!(ev.data.id in prev)) return prev;
              const next = { ...prev };
              delete next[ev.data.id];
              return next;
            });
          }
          setThreads((prev) => {
            const exists = prev.some((t) => t.id === ev.data.id);
            return exists
              ? prev.map((t) => (t.id === ev.data.id ? ev.data : t))
              : [ev.data, ...prev];
          });
          break;
        case "thread.stream":
          setThreadStreams((prev) => {
            if (ev.data.done) {
              if (!(ev.data.threadId in prev)) return prev;
              const next = { ...prev };
              delete next[ev.data.threadId];
              return next;
            }
            if (prev[ev.data.threadId] === ev.data.text) return prev;
            return { ...prev, [ev.data.threadId]: ev.data.text };
          });
          break;
        case "notification":
          void sendDesktopNotification(
            ev.data.title,
            ev.data.body,
            ev.data.id,
            ev.data.interaction,
          );
          break;
      }
    },
    [applySnapshot, syncMission],
  );

  // Single-snapshot startup: WebSocket delivers the initial snapshot immediately on open;
  // HTTP GET /api/snapshot only runs as fallback if WS has not hydrated within 1200ms.
  useEffect(() => {
    snapshotReceivedRef.current = false;
    const stopWs = connectDaemonStream(handleEvent, setConnected);
    const fallbackTimer = setTimeout(() => {
      if (snapshotReceivedRef.current) return;
      void daemonApi
        .getSnapshot()
        .then((snap) => {
          if (!snapshotReceivedRef.current) {
            applySnapshot(snap);
            setConnected(true);
          }
        })
        .catch(() => {
          setConnected(false);
        });
    }, 1200);

    return () => {
      clearTimeout(fallbackTimer);
      stopWs();
    };
  }, [applySnapshot, handleEvent, connEpoch]);

  useEffect(() => {
    if (!isTauriEnv()) return;
    const event = tauriListen<boolean>("sphere-open", ({ payload }) => {
      setSettingsOpen(false);
      setPlanningMode(null);
      setMissionEntry(payload ? {} : null);
      if (!payload && isMobileViewport) setRightVisible(false);
    });
    return () => {
      void event.then((off) => off());
    };
  }, [isMobileViewport]);

  useEffect(() => {
    document.title = `${config.name} — Agente Proactivo`;
  }, [config.name]);

  const updateConfig = useCallback(async (patch: Partial<BotConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
    try {
      const res = await daemonApi.updateConfig(patch);
      setConfig(res.config);
      setRemote(res.remote);
    } catch {
      // will resync on reconnect
    }
  }, []);

  const refreshModels = useCallback(async () => {
    try {
      const res = await daemonApi.refreshModels();
      setModels(res.models);
      setConfig(res.config);
    } catch {
      // ignore if daemon unreachable
    }
  }, []);

  // Stable callbacks to prevent unnecessary child re-renders across panes
  const handleRename = useCallback((name: string) => void updateConfig({ name }), [updateConfig]);
  const handleToggleTheme = useCallback(
    () => void updateConfig({ theme: resolvedDarkRef.current ? "light" : "dark" }),
    [updateConfig],
  );
  const handleKillSwitch = useCallback(() => void daemonApi.killSwitch(), []);
  const handleResumeRuntime = useCallback(() => void daemonApi.resumeRuntime(), []);
  const handleCancelQueuedMessage = useCallback(
    (id: string) => void daemonApi.cancelQueuedOrchestratorMessage(id),
    [],
  );
  const handleOpenSettings = useCallback(() => setSettingsOpen(true), []);
  const handleCloseSettings = useCallback(() => setSettingsOpen(false), []);
  const handleToggleRightPanel = useCallback(() => setRightVisible((v) => !v), []);
  const handleHideRightPanel = useCallback(() => setRightVisible(false), []);
  const handleChangeDefaults = useCallback(
    (next: { provider: ProviderId; model: string; effort: EffortLevel }) =>
      void updateConfig(next),
    [updateConfig],
  );
  const handleSendMessage = useCallback(
    (text: string) => void daemonApi.sendOrchestratorMessage(text),
    [],
  );
  const handleOpenThreadFromChat = useCallback((id: string) => {
    setRightVisible(true);
    setOpenThreadId(id);
  }, []);
  const handleTriggerDecision = useCallback(
    (messageId: string) => void daemonApi.triggerDecision(messageId),
    [],
  );
  const handleRejectDecision = useCallback(
    (messageId: string) => void daemonApi.rejectDecision(messageId),
    [],
  );
  const handleOpenThread = useCallback((id: string) => setOpenThreadId(id), []);
  const handleCloseThread = useCallback(() => setOpenThreadId(null), []);
  const handleCreateThread = useCallback(() => {
    void daemonApi.createThread().then((t) => setOpenThreadId(t.id));
  }, []);
  const handleCancelThread = useCallback((id: string) => void daemonApi.cancelThread(id), []);
  const handleCancelQueuedThreadMessage = useCallback(
    (threadId: string, id: string) =>
      void daemonApi.cancelQueuedThreadMessage(threadId, id),
    [],
  );
  const handleSendThreadMessage = useCallback(
    (
      id: string,
      text: string,
      override: { provider: ProviderId; model: string; effort: EffortLevel },
    ) => void daemonApi.sendThreadMessage(id, text, override),
    [],
  );
  const handleUpdateThreadConfig = useCallback(
    (
      id: string,
      patch: Partial<{
        provider: ProviderId;
        model: string;
        effort: EffortLevel;
        status: "running" | "done" | "cancelled";
      }>,
    ) => void daemonApi.updateThread(id, patch),
    [],
  );
  const handleApproveThread = useCallback((id: string) => void daemonApi.approveThread(id), []);
  const handleRejectThread = useCallback((id: string) => void daemonApi.rejectThread(id), []);
  const handleAddWatched = useCallback(
    (spec: string, localPath?: string) => void daemonApi.addWatched(spec, localPath),
    [],
  );
  const handleRemoveWatched = useCallback((id: string) => void daemonApi.removeWatched(id), []);
  const handleScanNow = useCallback(() => daemonApi.scanNow().then(() => undefined), []);
  const handleAskRepo = useCallback((repo: string, prNumber: number | null) => {
    const label = prNumber ? `${repo} #${prNumber}` : repo;
    void daemonApi.sendOrchestratorMessage(`Revisa el estado actual de ${label}`);
  }, []);
  const handleCreateGoal = useCallback(
    async (input: {
      title: string;
      successCriteria?: string;
      domain?: LifeDomain;
      repo?: string | null;
      cadenceMinutes?: number;
    }) => {
      await daemonApi.createGoal(input);
    },
    [],
  );
  const handleUpdateGoal = useCallback(async (id: string, patch: { status?: GoalStatus }) => {
    await daemonApi.updateGoal(id, patch);
  }, []);
  const handleDeleteGoal = useCallback(async (id: string) => {
    await daemonApi.deleteGoal(id);
  }, []);
  const handleRunGoal = useCallback(async (id: string) => {
    await daemonApi.runGoal(id);
  }, []);
  const handleCreateTask = useCallback(
    async (input: {
      title: string;
      domain?: LifeDomain;
      priority?: TaskPriority;
      dueAt?: string | null;
    }) => {
      await daemonApi.createTask(input);
    },
    [],
  );
  const handleUpdateTask = useCallback(
    async (id: string, patch: Partial<{ status: TaskStatus; priority: TaskPriority }>) => {
      await daemonApi.updateTask(id, patch);
    },
    [],
  );
  const handleDeleteTask = useCallback(async (id: string) => {
    await daemonApi.deleteTask(id);
  }, []);
  const handleUpdateConnector = useCallback(
    async (
      id: ConnectorId,
      patch: Partial<{
        enabled: boolean;
        transport: ConnectorTransport;
        syncIntervalMs: number;
        config: Partial<ConnectorConfig>;
      }>,
    ) => {
      await daemonApi.updateConnector(id, patch);
    },
    [],
  );
  const handleSyncConnector = useCallback(async (id: ConnectorId) => {
    await daemonApi.syncConnector(id);
  }, []);
  const handleSyncAllConnectors = useCallback(async () => {
    await daemonApi.syncAllConnectors();
  }, []);
  const handleRunBriefingNow = useCallback(async () => {
    await daemonApi.runBriefingNow();
  }, []);
  const handleCreateMcpServer = useCallback(
    async (input: {
      name: string;
      transport: McpTransport;
      url?: string | null;
      command?: string | null;
      args?: string[];
    }) => {
      await daemonApi.createMcpServer(input);
    },
    [],
  );
  const handleUpdateMcpServer = useCallback(
    async (id: string, patch: Partial<{ enabled: boolean; autoApproveReadOnly: boolean }>) => {
      await daemonApi.updateMcpServer(id, patch);
    },
    [],
  );
  const handleDeleteMcpServer = useCallback(async (id: string) => {
    await daemonApi.deleteMcpServer(id);
  }, []);
  const handleRefreshMcpServer = useCallback(async (id: string) => {
    await daemonApi.refreshMcpServer(id);
  }, []);
  const handleSyncAgyMcpServers = useCallback(async () => {
    await daemonApi.syncAgyMcpServers();
  }, []);
  const handleDiscoverMcpServers = useCallback(async () => {
    const res = await daemonApi.discoverMcpServers();
    return res.discovered;
  }, []);
  const handleImportMcpServer = useCallback(async (entry: DiscoveredMcpServer) => {
    await daemonApi.importMcpServer(entry);
  }, []);
  const handleCreateSchedule = useCallback(
    async (input: {
      title: string;
      prompt: string;
      kind: ScheduleKind;
      cronExpr?: string | null;
      runAt?: string | null;
    }) => {
      await daemonApi.createSchedule(input);
    },
    [],
  );
  const handleToggleSchedule = useCallback(async (id: string, enabled: boolean) => {
    await daemonApi.updateSchedule(id, { enabled });
  }, []);
  const handleDeleteSchedule = useCallback(async (id: string) => {
    await daemonApi.deleteSchedule(id);
  }, []);
  const handleRunSchedule = useCallback(async (id: string) => {
    await daemonApi.runSchedule(id);
  }, []);
  const handleSaveMemory = useCallback(async (name: MemoryFileName, content: string) => {
    await daemonApi.saveMemoryFile(name, content);
  }, []);
  const handleRunDreaming = useCallback(async () => {
    const res = await daemonApi.runDreaming();
    return res.summary;
  }, []);
  const handleRotateToken = useCallback(() => {
    void daemonApi.rotateToken().then((res) => {
      setConfig(res.config);
      setRemote(res.remote);
    });
  }, []);
  const handleReconnect = useCallback(() => setConnEpoch((n) => n + 1), []);
  const handleCloseMissions = useCallback(() => setMissionEntry(null), []);
  const handleClosePlanning = useCallback(() => setPlanningMode(null), []);
  const handleMissionThread = useCallback((id: string) => {
    setMissionEntry(null);
    setSettingsOpen(false);
    setRightVisible(true);
    setOpenThreadId(id);
  }, []);

  const showChatPane = !isMobileViewport || !rightVisible;
  const showRightPane = rightVisible;

  return (
    <div className={`app-shell${isMobileViewport ? " is-mobile" : ""}`}>
      {showChatPane && (
        <OrchestratorPane
          config={config}
          mood={mood}
          resolvedDark={resolvedDark}
          connected={connected}
          models={models}
          runtime={runtime}
          streamingText={orchestratorStream}
          messages={messages}
          threads={threads}
          onRename={handleRename}
          onToggleTheme={handleToggleTheme}
          onKillSwitch={handleKillSwitch}
          onResumeRuntime={handleResumeRuntime}
          onCancelQueuedMessage={handleCancelQueuedMessage}
          onOpenSettings={handleOpenSettings}
          onToggleRightPanel={handleToggleRightPanel}
          onRefreshModels={refreshModels}
          onChangeDefaults={handleChangeDefaults}
          onSendMessage={handleSendMessage}
          onOpenThread={handleOpenThreadFromChat}
          onTriggerDecision={handleTriggerDecision}
          onRejectDecision={handleRejectDecision}
        />
      )}

      {showRightPane && (
        <Suspense fallback={null}>
          <ThreadsRail
            missions={missions}
            onMissions={setMissionEntry}
            threads={threads}
            threadStreams={threadStreams}
            goals={goals}
            runtime={runtime}
            models={models}
            openThreadId={openThreadId}
            onRefreshModels={refreshModels}
            onOpenThread={handleOpenThread}
            onCloseThread={handleCloseThread}
            onCreateThread={handleCreateThread}
            onCancelThread={handleCancelThread}
            onCancelQueuedThreadMessage={handleCancelQueuedThreadMessage}
            onSendThreadMessage={handleSendThreadMessage}
            onUpdateThreadConfig={handleUpdateThreadConfig}
            onApproveThread={handleApproveThread}
            onRejectThread={handleRejectThread}
            onHidePanel={handleHideRightPanel}
          />
        </Suspense>
      )}

      {missionEntry && (
        <Suspense fallback={null}>
          <MissionsDialog
            entry={missionEntry}
            missions={missions}
            goals={goals}
            watched={watched}
            models={models}
            available={availableClis}
            threads={threads}
            onUpdate={syncMission}
            onClose={handleCloseMissions}
            onThread={handleMissionThread}
          />
        </Suspense>
      )}

      {planningMode && (
        <Suspense fallback={null}>
          <PlanningDialog
            initial={planningMode}
            close={handleClosePlanning}
            revision={[
              personalContext.calendar.syncedAt,
              ...tasks.map((t) => t.updatedAt),
              ...goals.map((g) => g.updatedAt),
              ...(preferences?.items ?? [])
                .filter((item) => item.status === "active" && item.key.startsWith("duration."))
                .map((item) => item.key + "=" + item.value),
            ].join("/")}
            complete={(id) => handleUpdateTask(id, { status: "done" })}
          />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            config={config}
            connected={connected}
            isMobileViewport={isMobileViewport}
            models={models}
            runtime={runtime}
            remote={remote}
            availableClis={availableClis}
            missions={missions}
            proactivity={proactivity}
            preferences={preferences}
            watched={watched}
            goals={goals}
            tasks={tasks}
            schedules={schedules}
            memory={memory}
            connectors={connectors}
            mcpServers={mcpServers}
            personalContext={personalContext}
            traces={traces}
            onClose={handleCloseSettings}
            onUpdateConfig={updateConfig}
            onKillSwitch={handleKillSwitch}
            onResumeRuntime={handleResumeRuntime}
            onRefreshModels={refreshModels}
            onRotateToken={handleRotateToken}
            onReconnect={handleReconnect}
            onOpenMissions={setMissionEntry}
            onOpenPlanning={setPlanningMode}
            onAddWatched={handleAddWatched}
            onRemoveWatched={handleRemoveWatched}
            onScanNow={handleScanNow}
            onAskRepo={handleAskRepo}
            onAskPrompt={handleSendMessage}
            onCreateGoal={handleCreateGoal}
            onUpdateGoal={handleUpdateGoal}
            onDeleteGoal={handleDeleteGoal}
            onRunGoal={handleRunGoal}
            onCreateTask={handleCreateTask}
            onUpdateTask={handleUpdateTask}
            onDeleteTask={handleDeleteTask}
            onUpdateConnector={handleUpdateConnector}
            onSyncConnector={handleSyncConnector}
            onSyncAllConnectors={handleSyncAllConnectors}
            onRunBriefingNow={handleRunBriefingNow}
            onCreateMcpServer={handleCreateMcpServer}
            onUpdateMcpServer={handleUpdateMcpServer}
            onDeleteMcpServer={handleDeleteMcpServer}
            onRefreshMcpServer={handleRefreshMcpServer}
            onSyncAgyMcpServers={handleSyncAgyMcpServers}
            onDiscoverMcpServers={handleDiscoverMcpServers}
            onImportMcpServer={handleImportMcpServer}
            onCreateSchedule={handleCreateSchedule}
            onToggleSchedule={handleToggleSchedule}
            onDeleteSchedule={handleDeleteSchedule}
            onRunSchedule={handleRunSchedule}
            onSaveMemory={handleSaveMemory}
            onRunDreaming={handleRunDreaming}
          />
        </Suspense>
      )}
    </div>
  );
}
