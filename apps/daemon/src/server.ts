import { Hono } from "hono";
import { cors } from "hono/cors";
import type {
  BotConfig,
  BotMood,
  DaemonSnapshot,
  EffortLevel,
  ProviderId,
} from "@agente-proactivo/shared";
import {
  buildRemoteAccessInfo,
  detectAvailableClis,
  type DaemonRuntimeConfig,
} from "./config";
import type { Store } from "./db";
import type { EventHub } from "./events";
import type { GitHubPoller } from "./github/poller";
import type { Orchestrator } from "./orchestrator";

export interface ServerDeps {
  store: Store;
  events: EventHub;
  orchestrator: Orchestrator;
  poller: GitHubPoller;
  runtime: DaemonRuntimeConfig;
}

export function isLoopbackAddress(ip: string | null | undefined): boolean {
  if (!ip) return true;
  return (
    ip === "127.0.0.1" ||
    ip === "::1" ||
    ip === "::ffff:127.0.0.1" ||
    ip === "localhost"
  );
}

export function authorizeRemoteRequest(params: {
  remoteIp: string | null | undefined;
  authHeader: string | undefined;
  queryToken?: string | null;
  config: BotConfig;
}): { ok: boolean; status?: 401 | 403; reason?: string } {
  if (isLoopbackAddress(params.remoteIp)) {
    return { ok: true };
  }
  if (!params.config.tailscaleEnabled) {
    return {
      ok: false,
      status: 403,
      reason: "Acceso remoto vía Tailscale desactivado en ajustes.",
    };
  }
  const bearer = params.authHeader?.startsWith("Bearer ")
    ? params.authHeader.slice(7).trim()
    : params.queryToken?.trim();

  if (!bearer || bearer !== params.config.remoteToken) {
    return { ok: false, status: 401, reason: "Token remoto inválido." };
  }
  return { ok: true };
}

export function createSnapshot(deps: ServerDeps): DaemonSnapshot {
  const config = deps.store.getConfig();
  return {
    config,
    mood: deps.orchestrator.getMood(),
    remote: buildRemoteAccessInfo(config, deps.runtime.port),
    availableClis: detectAvailableClis(),
    watched: deps.store.listWatched(),
    messages: deps.store.listOrchestratorMessages(),
    threads: deps.store.listThreads(),
  };
}

export function createHttpApp(deps: ServerDeps): Hono {
  const app = new Hono();

  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization"],
    }),
  );

  // Protect non-loopback requests (Android over Tailscale) with Bearer token
  app.use("/api/*", async (c, next) => {
    const remoteIp =
      c.req.header("x-agente-remote-ip") ??
      c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
      "127.0.0.1";
    const auth = authorizeRemoteRequest({
      remoteIp,
      authHeader: c.req.header("authorization"),
      queryToken: c.req.query("token"),
      config: deps.store.getConfig(),
    });
    if (!auth.ok) {
      return c.json({ error: auth.reason }, auth.status ?? 401);
    }
    await next();
  });

  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      service: "agente-proactivo-daemon",
      port: deps.runtime.port,
      demoMode: deps.runtime.demoMode,
    }),
  );

  app.get("/api/snapshot", (c) => c.json(createSnapshot(deps)));

  app.patch("/api/config", async (c) => {
    const patch = (await c.req.json()) as Partial<BotConfig>;
    const updated = deps.store.updateConfig(patch);
    deps.events.emit({ type: "config.updated", data: updated });
    deps.events.emit({
      type: "remote.updated",
      data: buildRemoteAccessInfo(updated, deps.runtime.port),
    });
    deps.events.emit({
      type: "mood.changed",
      data: { mood: deps.orchestrator.getMood() },
    });
    return c.json({
      config: updated,
      remote: buildRemoteAccessInfo(updated, deps.runtime.port),
    });
  });

  app.post("/api/config/rotate-token", (c) => {
    const updated = deps.store.rotateRemoteToken();
    const remote = buildRemoteAccessInfo(updated, deps.runtime.port);
    deps.events.emit({ type: "config.updated", data: updated });
    deps.events.emit({ type: "remote.updated", data: remote });
    return c.json({ config: updated, remote });
  });

  app.post("/api/mood", async (c) => {
    const body = (await c.req.json()) as { mood?: BotMood };
    if (!body.mood) return c.json({ error: "mood requerido" }, 400);
    if (body.mood === "paused") {
      const updated = deps.store.updateConfig({ paused: true });
      deps.events.emit({ type: "config.updated", data: updated });
    } else if (deps.store.getConfig().paused) {
      const updated = deps.store.updateConfig({ paused: false });
      deps.events.emit({ type: "config.updated", data: updated });
    }
    deps.orchestrator.setMood(body.mood);
    return c.json({ mood: deps.orchestrator.getMood() });
  });

  // ==================== WATCHED REPOS / PRS ====================

  app.get("/api/watched", (c) => c.json(deps.store.listWatched()));

  app.post("/api/watched", async (c) => {
    const body = (await c.req.json()) as {
      spec?: string;
      repo?: string;
      prNumber?: number | null;
      localPath?: string | null;
    };

    let repo = body.repo?.trim() ?? "";
    let prNumber: number | null = body.prNumber ?? null;

    if (!repo && body.spec) {
      const [repoPart, prPart] = body.spec.trim().split("#");
      repo = repoPart.trim();
      if (prPart) {
        const parsed = Number.parseInt(prPart, 10);
        if (!Number.isNaN(parsed)) prNumber = parsed;
      }
    }

    if (!repo || !repo.includes("/")) {
      return c.json(
        { error: "Usa el formato owner/repo o owner/repo#123" },
        400,
      );
    }

    const created = deps.store.addWatched({
      repo,
      prNumber,
      localPath: body.localPath ?? null,
    });
    deps.events.emit({ type: "watched.updated", data: deps.store.listWatched() });
    return c.json(created, 201);
  });

  app.delete("/api/watched/:id", (c) => {
    const removed = deps.store.removeWatched(c.req.param("id"));
    if (!removed) return c.json({ error: "No encontrado" }, 404);
    deps.events.emit({ type: "watched.updated", data: deps.store.listWatched() });
    return c.json({ ok: true });
  });

  app.post("/api/watched/scan", async (c) => {
    const result = await deps.poller.scanAll();
    return c.json(result);
  });

  // ==================== ORCHESTRATOR CHAT ====================

  app.post("/api/orchestrator/messages", async (c) => {
    const body = (await c.req.json()) as { text?: string };
    const text = body.text?.trim();
    if (!text) return c.json({ error: "text requerido" }, 400);
    const result = await deps.orchestrator.handleOrchestratorMessage(text);
    return c.json(result, 201);
  });

  app.post("/api/orchestrator/decisions/:messageId", async (c) => {
    const updated = await deps.orchestrator.handleDecision(
      c.req.param("messageId"),
    );
    if (!updated) return c.json({ error: "Decisión no encontrada" }, 404);
    return c.json(updated);
  });

  app.post("/api/orchestrator/simulate", async (c) => {
    await deps.orchestrator.simulateProactiveEvent();
    return c.json({ ok: true });
  });

  // ==================== THREADS (RIGHT PANEL) ====================

  app.post("/api/threads", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { title?: string };
    const thread = deps.orchestrator.createManualThread(body.title);
    return c.json(thread, 201);
  });

  app.patch("/api/threads/:id", async (c) => {
    const id = c.req.param("id");
    const body = (await c.req.json()) as {
      provider?: ProviderId;
      model?: string;
      effort?: EffortLevel;
      status?: "running" | "done";
      title?: string;
    };
    const updated = deps.store.updateThread(id, body);
    if (!updated) return c.json({ error: "Hilo no encontrado" }, 404);
    deps.events.emit({ type: "thread.updated", data: updated });
    return c.json(updated);
  });

  app.post("/api/threads/:id/messages", async (c) => {
    const id = c.req.param("id");
    const body = (await c.req.json()) as {
      text?: string;
      provider?: ProviderId;
      model?: string;
      effort?: EffortLevel;
    };
    const text = body.text?.trim();
    if (!text) return c.json({ error: "text requerido" }, 400);
    try {
      const updated = await deps.orchestrator.handleThreadMessage(id, text, {
        provider: body.provider,
        model: body.model,
        effort: body.effort,
      });
      return c.json(updated, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        404,
      );
    }
  });

  app.post("/api/threads/:id/approve", async (c) => {
    try {
      const updated = await deps.orchestrator.approveThread(c.req.param("id"));
      return c.json(updated);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.post("/api/threads/:id/reject", (c) => {
    try {
      const updated = deps.orchestrator.rejectThread(c.req.param("id"));
      return c.json(updated);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        404,
      );
    }
  });

  return app;
}
