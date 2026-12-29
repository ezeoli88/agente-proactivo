import type { ServerWebSocket } from "bun";
import { buildRemoteAccessInfo, loadRuntimeConfig } from "./config";
import { Store } from "./db";
import { EventHub } from "./events";
import { GitHubPoller } from "./github/poller";
import { Orchestrator } from "./orchestrator";
import {
  authorizeRemoteRequest,
  createHttpApp,
  createSnapshot,
} from "./server";

interface WsClientData {
  id: string;
}

const runtime = loadRuntimeConfig();
const store = new Store(runtime.dbPath);
const events = new EventHub();
const orchestrator = new Orchestrator(store, events, runtime);
const poller = new GitHubPoller(
  store,
  (change) => orchestrator.handleGitHubChange(change),
  () => events.emit({ type: "watched.updated", data: store.listWatched() }),
);

const deps = { store, events, orchestrator, poller, runtime };
const app = createHttpApp(deps);

const wsClients = new Set<ServerWebSocket<WsClientData>>();

events.subscribe((event) => {
  const frame = JSON.stringify(event);
  for (const ws of wsClients) {
    try {
      ws.send(frame);
    } catch {
      wsClients.delete(ws);
    }
  }
});

// Bind on 0.0.0.0 so both 127.0.0.1 and Tailscale IP (when enabled) are reachable;
// authorizeRemoteRequest strictly enforces loopback-only unless Tailscale + Bearer token are enabled.
const server = Bun.serve<WsClientData>({
  port: runtime.port,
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
        data: { id: crypto.randomUUID() },
      });
      if (upgraded) return undefined;
      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    // Pass actual client IP into Hono auth middleware
    const forwarded = new Headers(req.headers);
    forwarded.set("x-agente-remote-ip", remoteIp);
    const wrappedReq = new Request(req, { headers: forwarded });
    return app.fetch(wrappedReq);
  },
  websocket: {
    open(ws) {
      wsClients.add(ws);
      ws.send(
        JSON.stringify({
          type: "snapshot",
          data: createSnapshot(deps),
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

const remote = buildRemoteAccessInfo(store.getConfig(), runtime.port);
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
  poller.stop();
  server.stop();
  store.close();
  process.exit(0);
});
