import { useCallback, useEffect, useState } from "react";
import type {
  AgentThread,
  BotConfig,
  BotMood,
  DaemonEvent,
  DaemonSnapshot,
  EffortLevel,
  OrchestratorMessage,
  ProviderId,
  RemoteAccessInfo,
  WatchedTarget,
} from "@agente-proactivo/shared";
import { OrchestratorPane } from "./components/OrchestratorPane";
import { SettingsModal } from "./components/SettingsModal";
import { ThreadsRail } from "./components/ThreadsRail";
import { connectDaemonStream, daemonApi } from "./lib/api";
import { sendDesktopNotification } from "./lib/notifications";

const FALLBACK_CONFIG: BotConfig = {
  name: "Koda",
  finish: "obsidiana",
  paused: false,
  provider: "claude",
  model: "sonnet-4-6",
  effort: "high",
  pollIntervalMs: 120_000,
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
};

export function App() {
  const [connected, setConnected] = useState(false);
  const [connEpoch, setConnEpoch] = useState(0);
  const [config, setConfig] = useState<BotConfig>(FALLBACK_CONFIG);
  const [mood, setMood] = useState<BotMood>("idle");
  const [remote, setRemote] = useState<RemoteAccessInfo>(FALLBACK_REMOTE);
  const [availableClis, setAvailableClis] = useState<Record<string, boolean>>({});
  const [watched, setWatched] = useState<WatchedTarget[]>([]);
  const [messages, setMessages] = useState<OrchestratorMessage[]>([]);
  const [threads, setThreads] = useState<AgentThread[]>([]);

  const [rightVisible, setRightVisible] = useState(true);
  const [openThreadId, setOpenThreadId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const applySnapshot = useCallback((snap: DaemonSnapshot) => {
    setConfig(snap.config);
    setMood(snap.mood);
    setRemote(snap.remote);
    setAvailableClis(snap.availableClis);
    setWatched(snap.watched);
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
        case "watched.updated":
          setWatched(ev.data);
          break;
        case "orchestrator.message":
          setMessages((prev) =>
            prev.some((m) => m.id === ev.data.id) ? prev : [...prev, ev.data],
          );
          break;
        case "orchestrator.message.updated":
          setMessages((prev) =>
            prev.map((m) => (m.id === ev.data.id ? ev.data : m)),
          );
          break;
        case "thread.created":
          setThreads((prev) =>
            prev.some((t) => t.id === ev.data.id)
              ? prev
              : [ev.data, ...prev],
          );
          break;
        case "thread.updated":
          setThreads((prev) => {
            const exists = prev.some((t) => t.id === ev.data.id);
            return exists
              ? prev.map((t) => (t.id === ev.data.id ? ev.data : t))
              : [ev.data, ...prev];
          });
          break;
        case "notification":
          void sendDesktopNotification(ev.data.title, ev.data.body);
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

  return (
    <div className="app-shell">
      <OrchestratorPane
        config={config}
        mood={mood}
        connected={connected}
        messages={messages}
        threads={threads}
        onRename={(name) => void updateConfig({ name })}
        onSetMood={(nextMood) => {
          setMood(nextMood);
          void daemonApi.setMood(nextMood);
        }}
        onTogglePause={() => void updateConfig({ paused: !config.paused })}
        onSimulate={() => void daemonApi.simulateProactiveEvent()}
        onOpenSettings={() => setSettingsOpen(true)}
        onToggleRightPanel={() => setRightVisible((v) => !v)}
        onChangeDefaults={(next) => void updateConfig(next)}
        onSendMessage={(text) => {
          setRightVisible(true);
          void daemonApi.sendOrchestratorMessage(text);
        }}
        onOpenThread={(id) => {
          setRightVisible(true);
          setOpenThreadId(id);
        }}
        onTriggerDecision={(messageId) =>
          void daemonApi.triggerDecision(messageId)
        }
      />

      {rightVisible && (
        <ThreadsRail
          threads={threads}
          watched={watched}
          availableClis={availableClis}
          remote={remote}
          openThreadId={openThreadId}
          onOpenThread={(id) => setOpenThreadId(id)}
          onCloseThread={() => setOpenThreadId(null)}
          onCreateThread={() => {
            void daemonApi.createThread().then((t) => setOpenThreadId(t.id));
          }}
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
          onHidePanel={() => setRightVisible(false)}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          config={config}
          remote={remote}
          onClose={() => setSettingsOpen(false)}
          onUpdateConfig={(patch) => void updateConfig(patch)}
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
