import { useCallback, useEffect, useState } from "react";
import {
  createEmptyPersonalContext,
  createFallbackCatalogMap,
  type AgentGoal,
  type AgentSchedule,
  type AgentThread,
  type BotConfig,
  type BotMood,
  type ConnectorState,
  type DaemonEvent,
  type DaemonSnapshot,
  type McpServerState,
  type MemoryFile,
  type ModelCatalogMap,
  type OrchestratorMessage,
  type PersonalContextSnapshot,
  type PersonalTask,
  type RemoteAccessInfo,
  type RunTrace,
  type RuntimeState,
  type WatchedTarget,
} from "@agente-proactivo/shared";
import { OrchestratorPane } from "./components/OrchestratorPane";
import { SettingsModal } from "./components/SettingsModal";
import { ThreadsRail } from "./components/ThreadsRail";
import { isAndroidApp, setAndroidTheme } from "./lib/androidBridge";
import { connectDaemonStream, daemonApi } from "./lib/api";
import { sendDesktopNotification } from "./lib/notifications";

const STORAGE_THEME_KEY = "agente_proactivo_theme";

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
  const [tasks, setTasks] = useState<PersonalTask[]>([]);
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
  const [resolvedDark, setResolvedDark] = useState(() => {
    if (typeof document !== "undefined" && document.documentElement.dataset.theme) {
      return document.documentElement.dataset.theme === "dark";
    }
    return true;
  });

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
    const onResize = () => {
      setIsMobileViewport(isAndroidApp() || window.innerWidth <= 720);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const applySnapshot = useCallback((snap: DaemonSnapshot) => {
    setConfig(snap.config);
    setMood(snap.mood);
    setRemote(snap.remote);
    setAvailableClis(snap.availableClis);
    if (snap.models) setModels(snap.models);
    if (snap.runtime) setRuntime(snap.runtime);
    setWatched(snap.watched);
    setGoals(snap.goals ?? []);
    setTasks(snap.tasks ?? []);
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
              const next = { ...prev };
              delete next[ev.data.threadId];
              return next;
            }
            return { ...prev, [ev.data.threadId]: ev.data.text };
          });
          break;
        case "notification":
          void sendDesktopNotification(ev.data.title, ev.data.body, ev.data.id);
          break;
      }
    },
    [applySnapshot],
  );

  useEffect(() => {
    void daemonApi
      .getSnapshot()
      .then((snap) => {
        applySnapshot(snap);
        setConnected(true);
      })
      .catch(() => {
        setConnected(false);
      });

    return connectDaemonStream(handleEvent, setConnected);
  }, [applySnapshot, handleEvent, connEpoch]);

  useEffect(() => {
    document.title = `${config.name} — Agente Proactivo`;
  }, [config.name]);

  const updateConfig = async (patch: Partial<BotConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
    try {
      const res = await daemonApi.updateConfig(patch);
      setConfig(res.config);
      setRemote(res.remote);
    } catch {
      // will resync on reconnect
    }
  };

  const refreshModels = useCallback(async () => {
    try {
      const res = await daemonApi.refreshModels();
      setModels(res.models);
      setConfig(res.config);
    } catch {
      // ignore if daemon unreachable
    }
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
          onRename={(name) => void updateConfig({ name })}
          onToggleTheme={() =>
            void updateConfig({ theme: resolvedDark ? "light" : "dark" })
          }
          onKillSwitch={() => void daemonApi.killSwitch()}
          onResumeRuntime={() => void daemonApi.resumeRuntime()}
          onCancelQueuedMessage={(id) =>
            void daemonApi.cancelQueuedOrchestratorMessage(id)
          }
          onOpenSettings={() => setSettingsOpen(true)}
          onToggleRightPanel={() => setRightVisible((v) => !v)}
          onRefreshModels={refreshModels}
          onChangeDefaults={(next) => void updateConfig(next)}
          onSendMessage={(text) => {
            void daemonApi.sendOrchestratorMessage(text);
          }}
          onOpenThread={(id) => {
            setRightVisible(true);
            setOpenThreadId(id);
          }}
          onTriggerDecision={(messageId) =>
            void daemonApi.triggerDecision(messageId)
          }
          onRejectDecision={(messageId) =>
            void daemonApi.rejectDecision(messageId)
          }
        />
      )}

      {showRightPane && (
        <ThreadsRail
          threads={threads}
          threadStreams={threadStreams}
          watched={watched}
          goals={goals}
          tasks={tasks}
          schedules={schedules}
          memory={memory}
          connectors={connectors}
          mcpServers={mcpServers}
          personalContext={personalContext}
          traces={traces}
          runtime={runtime}
          availableClis={availableClis}
          models={models}
          remote={remote}
          openThreadId={openThreadId}
          onRefreshModels={refreshModels}
          onOpenThread={(id) => setOpenThreadId(id)}
          onCloseThread={() => setOpenThreadId(null)}
          onCreateThread={() => {
            void daemonApi.createThread().then((t) => setOpenThreadId(t.id));
          }}
          onCancelThread={(id) => void daemonApi.cancelThread(id)}
          onCancelQueuedThreadMessage={(threadId, id) =>
            void daemonApi.cancelQueuedThreadMessage(threadId, id)
          }
          onSendThreadMessage={(id, text, override) =>
            void daemonApi.sendThreadMessage(id, text, override)
          }
          onUpdateThreadConfig={(id, patch) =>
            void daemonApi.updateThread(id, patch)
          }
          onApproveThread={(id) => void daemonApi.approveThread(id)}
          onRejectThread={(id) => void daemonApi.rejectThread(id)}
          onAddWatched={(spec, localPath) =>
            void daemonApi.addWatched(spec, localPath)
          }
          onRemoveWatched={(id) => void daemonApi.removeWatched(id)}
          onScanNow={() => daemonApi.scanNow().then(() => undefined)}
          onAskRepo={(repo, prNumber) => {
            const label = prNumber ? `${repo} #${prNumber}` : repo;
            void daemonApi.sendOrchestratorMessage(
              `Revisa el estado actual de ${label}`,
            );
          }}
          onCreateGoal={async (input) => {
            await daemonApi.createGoal(input);
          }}
          onUpdateGoal={async (id, patch) => {
            await daemonApi.updateGoal(id, patch);
          }}
          onDeleteGoal={async (id) => {
            await daemonApi.deleteGoal(id);
          }}
          onRunGoal={async (id) => {
            await daemonApi.runGoal(id);
          }}
          onCreateTask={async (input) => {
            await daemonApi.createTask(input);
          }}
          onUpdateTask={async (id, patch) => {
            await daemonApi.updateTask(id, patch);
          }}
          onDeleteTask={async (id) => {
            await daemonApi.deleteTask(id);
          }}
          onUpdateConnector={async (id, patch) => {
            await daemonApi.updateConnector(id, patch);
          }}
          onSyncConnector={async (id) => {
            await daemonApi.syncConnector(id);
          }}
          onSyncAllConnectors={async () => {
            await daemonApi.syncAllConnectors();
          }}
          onRunBriefingNow={async () => {
            await daemonApi.runBriefingNow();
          }}
          onCreateMcpServer={async (input) => {
            await daemonApi.createMcpServer(input);
          }}
          onUpdateMcpServer={async (id, patch) => {
            await daemonApi.updateMcpServer(id, patch);
          }}
          onDeleteMcpServer={async (id) => {
            await daemonApi.deleteMcpServer(id);
          }}
          onRefreshMcpServer={async (id) => {
            await daemonApi.refreshMcpServer(id);
          }}
          onSyncAgyMcpServers={async () => {
            await daemonApi.syncAgyMcpServers();
          }}
          onDiscoverMcpServers={async () => {
            const res = await daemonApi.discoverMcpServers();
            return res.discovered;
          }}
          onImportMcpServer={async (entry) => {
            await daemonApi.importMcpServer(entry);
          }}
          onAskPrompt={(prompt) => {
            void daemonApi.sendOrchestratorMessage(prompt);
          }}
          onCreateSchedule={async (input) => {
            await daemonApi.createSchedule(input);
          }}
          onToggleSchedule={async (id, enabled) => {
            await daemonApi.updateSchedule(id, { enabled });
          }}
          onDeleteSchedule={async (id) => {
            await daemonApi.deleteSchedule(id);
          }}
          onRunSchedule={async (id) => {
            await daemonApi.runSchedule(id);
          }}
          onSaveMemory={async (name, content) => {
            await daemonApi.saveMemoryFile(name, content);
          }}
          onRunDreaming={async () => {
            const res = await daemonApi.runDreaming();
            return res.summary;
          }}
          onHidePanel={() => setRightVisible(false)}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          config={config}
          models={models}
          runtime={runtime}
          remote={remote}
          onClose={() => setSettingsOpen(false)}
          onUpdateConfig={(patch) => void updateConfig(patch)}
          onRefreshModels={refreshModels}
          onRotateToken={() =>
            void daemonApi.rotateToken().then((res) => {
              setConfig(res.config);
              setRemote(res.remote);
            })
          }
          onReconnect={() => setConnEpoch((n) => n + 1)}
        />
      )}
    </div>
  );
}
