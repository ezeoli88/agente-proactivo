import type { ServerWebSocket } from "bun";
import { buildRemoteAccessInfo, loadRuntimeConfig } from "./config";
import { ConnectorManager } from "./connectors/manager";
import { Store } from "./db";
import { EventHub } from "./events";
import { GitHubIdentityService } from "./github/identity";
import { GitHubPoller } from "./github/poller";
import { DreamingEngine } from "./memory/dreaming";
import { MemoryStore } from "./memory/store";
import { Orchestrator } from "./orchestrator";
import { ModelRegistry } from "./runner/models";
import { AgentScheduler } from "./runtime/scheduler";
import {
  authorizeRemoteRequest,
  createHttpApp,
  createSnapshot,
  trustedSurface,
} from "./server";

interface WsClientData {
  includePreferences: boolean;
  minimal: boolean;
  id: string;
}

const MINIMAL_WS_EVENTS = new Set([
  "config.updated",
  "mood.changed",
  "proactivity.updated",
]);

const runtime = loadRuntimeConfig();
const store = new Store(runtime.dbPath);
const recovered = store.recoverInterruptedRuns();
if (recovered.recoveredThreads > 0 || recovered.recoveredTraces > 0) {
  console.log(
    `[daemon] Recuperación durable: ${recovered.recoveredThreads} hilos y ${recovered.recoveredTraces} trazas interrumpidas marcadas.`,
  );
}

const events = new EventHub();
const memory = new MemoryStore(runtime.memoryDir);
const models = new ModelRegistry({
  demoMode: runtime.demoMode,
  onUpdated: (catalogs) => {
    const reconciled = store.reconcileConfigWithCatalogs(catalogs);
    if (reconciled) {
      events.emit({ type: "config.updated", data: reconciled });
    }
    events.emit({ type: "models.updated", data: catalogs });
  },
});
store.reconcileConfigWithCatalogs(models.getCatalogs());

const orchestrator = new Orchestrator(store, events, runtime, models, memory);
const github = new GitHubIdentityService({ demoMode: runtime.demoMode });
const connectors = new ConnectorManager(store, events, runtime);
connectors.attachHandlers({
  onCalendarAlert: (alert) => orchestrator.handleCalendarAlert(alert),
  onGmailAlert: (alert) => orchestrator.handleGmailAlert(alert),
  getUserContext: () => orchestrator.buildPersonalTriageContext(),
});
const dreaming = new DreamingEngine(
  store,
  memory,
  events,
  runtime,
  models,
  () => orchestrator.emitRuntimeState(),
);
const poller = new GitHubPoller(
  store,
  (change) => orchestrator.handleGitHubChange(change),
  () => events.emit({ type: "watched.updated", data: store.listWatched() }),
);
const scheduler = new AgentScheduler(store, {
  onProactivityTick: (now) => orchestrator.proactivity.tick(now),
  onScheduleDue: (sch) => orchestrator.handleScheduleExecution(sch),
  onGoalDue: (goal) => orchestrator.handleGoalReview(goal, "goal"),
  onTaskDue: (task) => orchestrator.handleDueTask(task),
  onSchedulesUpdated: () =>
    events.emit({ type: "schedules.updated", data: store.listSchedules() }),
  onGoalsUpdated: () =>
    events.emit({ type: "goals.updated", data: store.listGoals() }),
});
orchestrator.attachServices({
  dreaming,
  github,
  connectors,
  onScanGitHub: async () => {
    await poller.scanAll();
  },
});

const deps = {
  store,
  events,
  orchestrator,
  poller,
  github,
  connectors,
  models,
  memory,
  dreaming,
  scheduler,
  runtime,
};
const app = createHttpApp(deps);

const wsClients = new Set<ServerWebSocket<WsClientData>>();

events.subscribe((event) => {
  if (wsClients.size === 0) return;
  let frame: string | null = null;
  for (const ws of wsClients) {
    if (ws.data.minimal && !MINIMAL_WS_EVENTS.has(event.type)) continue;
    if (event.type === "preferences.updated" && !ws.data.includePreferences) continue;
    if (frame === null) frame = JSON.stringify(event);
    try {
      ws.send(frame);
    } catch {
      wsClients.delete(ws);
    }
  }
});

const server = Bun.serve<WsClientData>({
  port: runtime.port,
  // Keep SSE alive between 25s heartbeats and allow slow, confirmed provider calls.
  idleTimeout: 130,
  hostname: "0.0.0.0",
  fetch(req, srv) {
    const url = new URL(req.url);
    const remoteIp = srv.requestIP(req)?.address ?? "127.0.0.1";

    if (url.pathname === "/ws") {
      const auth = authorizeRemoteRequest({
        remoteIp,
        authHeader: req.headers.get("authorization") ?? undefined,
        queryToken: url.searchParams.get("token"),
        config: store.getConfig(),
      });
      if (!auth.ok) {
        return new Response(auth.reason ?? "Unauthorized", {
          status: auth.status ?? 401,
        });
      }
      const upgraded = srv.upgrade(req, {
        data: {
          id: crypto.randomUUID(),
          includePreferences: trustedSurface(req.headers.get("origin")),
          minimal: url.searchParams.get("scope") === "minimal",
        },
      });
      if (upgraded) return undefined;
      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    const forwarded = new Headers(req.headers);
    forwarded.set("x-agente-remote-ip", remoteIp);
    const wrappedReq = new Request(req, { headers: forwarded });
    return app.fetch(wrappedReq);
  },
  websocket: {
    perMessageDeflate: true,
    open(ws) {
      wsClients.add(ws);
      if (ws.data.minimal) {
        const config = store.getConfig();
        ws.send(
          JSON.stringify({
            type: "snapshot",
            data: {
              config,
              mood: orchestrator.getMood(),
              proactivity: {
                settings: orchestrator.proactivity.attention.settings,
              },
            },
          }),
        );
        return;
      }
      ws.send(
        JSON.stringify({
          type: "snapshot",
          data: createSnapshot(deps, ws.data.includePreferences),
        }),
      );
    },
    message(ws, message) {
      if (message === "ping") {
        ws.send("pong");
      }
    },
    close(ws) {
      wsClients.delete(ws);
    },
  },
});

poller.start();
scheduler.start();
connectors.start();
if (!runtime.demoMode) {
  void connectors.syncAgyMcpServers().then((servers) => {
    if (servers.length > 0) {
      const summary = servers
        .map((s) => `${s.name}(${s.tools.length})`)
        .join(" · ");
      console.log(`[daemon] MCPs de agy sincronizados: ${summary}`);
    }
  });
}
void github.getProfile().then((p) => {
  if (p.authenticated && p.login) {
    console.log(
      `[daemon] GitHub CLI detectado: ${p.login} (${p.repos.filter((r) => !r.isArchived).length} repos activos)`,
    );
  }
});
void models.refreshAll().then((catalogs) => {
  const summary = Object.values(catalogs)
    .map((c) => `${c.provider}:${c.models.length}(${c.source})`)
    .join(" · ");
  console.log(`[daemon] Modelos detectados: ${summary}`);
});

const remote = buildRemoteAccessInfo(
  store.getConfig(),
  runtime.port,
  runtime.apkPath,
);
console.log(`[daemon] ${store.getConfig().name} escuchando en ${remote.localUrl}`);
if (remote.tailscaleUrl) {
  console.log(
    `[daemon] Tailscale detectado: ${remote.tailscaleUrl} (${remote.enabled ? "ACTIVO" : "desactivado en ajustes"})`,
  );
}
if (runtime.demoMode) {
  console.log("[daemon] Ejecutando en AGENTE_DEMO_MODE=1");
}

process.on("SIGINT", () => {
  orchestrator.missions.deliveries.stopAll();
  connectors.stop();
  scheduler.stop();
  poller.stop();
  server.stop();
  store.close();
  process.exit(0);
});
