import { existsSync } from "node:fs";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { planDay } from "./runtime/planning";
import {report,performanceSettings} from "./runtime/performance";
import {
  isConnectorId,
  isConnectorTransport,
  isLifeDomain,
  isMcpTransport,
  isTaskPriority,
  isTaskStatus,
  type BotConfig,
  type ConnectorConfig,
  type ConnectorTransport,
  type DaemonSnapshot,
  type EffortLevel,
  type GoalStatus,
  type LifeDomain,
  type McpTransport,
  type ProviderId,
  type ScheduleAction,
  type ScheduleKind,
  type SurfaceId,
  type TaskPriority,
  type TaskStatus,
} from "@agente-proactivo/shared";
import {
  buildRemoteAccessInfo,
  detectAvailableClis,
  type DaemonRuntimeConfig,
} from "./config";
import type { ConnectorManager } from "./connectors/manager";
import type { Store } from "./db";
import type { EventHub } from "./events";
import type { GitHubIdentityService } from "./github/identity";
import type { GitHubPoller } from "./github/poller";
import type { DreamingEngine } from "./memory/dreaming";
import { isMemoryFileName, type MemoryStore } from "./memory/store";
import type { Orchestrator } from "./orchestrator";
import { simulate, validateRule } from "./runtime/proactivity";
import { randomUUID } from "node:crypto";
import type { ModelRegistry } from "./runner/models";
import {
  computeNextCronRun,
  resolveRelativeOrIsoTime,
  type AgentScheduler,
} from "./runtime/scheduler";

export interface ServerDeps {
  store: Store;
  events: EventHub;
  orchestrator: Orchestrator;
  poller: GitHubPoller;
  github?: GitHubIdentityService;
  connectors?: ConnectorManager;
  models: ModelRegistry;
  memory: MemoryStore;
  dreaming: DreamingEngine;
  scheduler: AgentScheduler;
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

function parseSurfaceHeader(raw: string | undefined): SurfaceId {
  if (raw === "desktop" || raw === "web" || raw === "android" || raw === "system") {
    return raw;
  }
  return "web";
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderMobileInstallHtml(params: {
  botName: string;
  baseUrl: string;
  token: string;
  apkAvailable: boolean;
  apkSizeBytes: number | null;
}): string {
  const sizeLabel =
    params.apkSizeBytes !== null
      ? `${(params.apkSizeBytes / (1024 * 1024)).toFixed(1)} MB`
      : null;
  const downloadUrl = `/download/agente-proactivo.apk?token=${encodeURIComponent(params.token)}`;
  const pairDeepLink = `agenteproactivo://pair?url=${encodeURIComponent(params.baseUrl)}&token=${encodeURIComponent(params.token)}`;
  const pairingJson = JSON.stringify({
    url: params.baseUrl,
    token: params.token,
  });

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${escapeHtml(params.botName)} — Instalar App Android</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      background: #faf9f7;
      color: #18181b;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, system-ui, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: #ffffff;
      border: 1px solid rgba(24,24,27,0.1);
      border-radius: 20px;
      padding: 28px 22px;
      box-shadow: 0 12px 32px rgba(0,0,0,0.06);
      display: flex;
      flex-direction: column;
      gap: 18px;
    }
    .head {
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 10px;
    }
    h1 { margin: 0; font-size: 20px; font-weight: 600; letter-spacing: -0.02em; }
    p { margin: 0; font-size: 13.5px; line-height: 1.5; color: #52525b; }
    .step {
      background: #f5f4f1;
      border: 1px solid rgba(24,24,27,0.08);
      border-radius: 14px;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .step-title { font-size: 12.5px; font-weight: 600; color: #18181b; }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      width: 100%;
      padding: 12px 16px;
      border-radius: 11px;
      font-size: 14px;
      font-weight: 500;
      text-decoration: none;
      border: 0;
      cursor: pointer;
    }
    .btn-primary { background: #18181b; color: #ffffff; }
    .btn-outline { background: #ffffff; color: #18181b; border: 1px solid rgba(24,24,27,0.18); }
    .btn-disabled { background: #e4e4e7; color: #71717a; pointer-events: none; }
    .mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11.5px;
      color: #52525b;
      word-break: break-all;
    }
    .hint { font-size: 12px; color: #71717a; line-height: 1.45; }
    @media (prefers-color-scheme: dark) {
      body { background: #111113; color: #f4f4f5; }
      .card { background: #18181c; border-color: rgba(255,255,255,0.1); box-shadow: 0 12px 32px rgba(0,0,0,0.45); }
      p, .mono { color: #b4b4be; }
      .hint { color: #8c8c98; }
      .step { background: #202026; border-color: rgba(255,255,255,0.08); }
      .step-title { color: #f4f4f5; }
      .btn-primary { background: #f4f4f5; color: #111113; }
      .btn-outline { background: #18181c; color: #f4f4f5; border-color: rgba(255,255,255,0.18); }
      .btn-disabled { background: #27272e; color: #71717a; }
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="head">
      <svg width="56" height="56" viewBox="0 0 56 56" aria-hidden="true">
        <defs>
          <radialGradient id="g" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stop-color="#3a3a44" />
            <stop offset="60%" stop-color="#1c1c21" />
            <stop offset="100%" stop-color="#101013" />
          </radialGradient>
        </defs>
        <circle cx="28" cy="28" r="24" fill="url(#g)" />
        <ellipse cx="20" cy="17" rx="6" ry="2.8" transform="rotate(-32 20 17)" fill="rgba(255,255,255,0.22)" />
        <ellipse cx="21" cy="28" rx="2.7" ry="4.5" fill="#fafaf9" />
        <ellipse cx="35" cy="28" rx="2.7" ry="4.5" fill="#fafaf9" />
      </svg>
      <h1>${escapeHtml(params.botName)} para Android</h1>
      <p>Descargá e instalá la app nativa para conectarte a tu PC por Tailscale.</p>
    </div>

    <div class="step">
      <div class="step-title">Instalar y abrir</div>
      ${
        params.apkAvailable
          ? `<a class="btn btn-primary" href="${downloadUrl}">Descargar APK${sizeLabel ? ` (${sizeLabel})` : ""}</a>
             <div class="hint">Tocá el APK y elegí <strong>Instalar</strong>. Si te pide vinculación, volvé a esta página y usá el enlace de abajo.</div>`
          : `<span class="btn btn-disabled">APK aún no compilado</span>
             <div class="hint">Ejecutá <code>bun run build:android</code> en tu PC para generar el APK.</div>`
      }
    </div>

    <details class="step">
      <summary class="step-title" style="cursor:pointer">Vincular la app instalada o actualizar el token</summary>
      <a class="btn btn-outline" href="${pairDeepLink}">Vincular app instalada</a>
      <div class="mono">${escapeHtml(params.baseUrl)}</div>
      <button type="button" class="btn btn-outline" id="copyBtn">Copiar JSON de conexión</button>
    </details>
  </main>

  <script>
    const payload = ${JSON.stringify(pairingJson)};
    document.getElementById("copyBtn").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(payload);
        document.getElementById("copyBtn").textContent = "Copiado ✓";
      } catch {
        prompt("Copiá este JSON:", payload);
      }
    });
  </script>
</body>
</html>`;
}

export const trustedSurface = (origin?: string | null) =>
  !origin ||
  /^(?:https?:\/\/(?:localhost|127\.0\.0\.1|tauri\.localhost|appassets\.androidplatform\.net)(?::\d+)?|tauri:\/\/localhost)$/.test(
    origin,
  );

export function createSnapshot(deps: ServerDeps, includePreferences = true): DaemonSnapshot {
  const config = deps.store.getConfig();
  return {
    config,
    mood: deps.orchestrator.getMood(),
    remote: buildRemoteAccessInfo(config, deps.runtime.port, deps.runtime.apkPath),
    availableClis: detectAvailableClis(),
    models: deps.models.getCatalogs(),
    runtime: deps.orchestrator.getRuntimeState(),
    watched: deps.store.listWatched(),
    goals: deps.store.listGoals(),
    tasks: deps.store.listTasks(),
    proactivity: deps.orchestrator.proactivity.snapshot(),
    preferences: includePreferences ? deps.store.preferences.snapshot() : undefined,
    missions: deps.orchestrator.missions.list(),
    schedules: deps.store.listSchedules(),
    memory: deps.memory.listFiles(),
    connectors: deps.store.listConnectors(),
    mcpServers: deps.store.listMcpServers(),
    personalContext: deps.store.getPersonalContextSnapshot(),
    pendingActions: deps.store.listPendingActions(),
    traces: deps.store.listTraces(50),
    messages: deps.store.listOrchestratorMessages(),
    threads: deps.store.listThreads(),
  };
}

export function createHttpApp(deps: ServerDeps): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    c.header("Access-Control-Allow-Private-Network", "true");
    await next();
  });

  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "X-Agente-Surface"],
    }),
  );

  app.use("/api/*", async (c, next) => {
    await next();
    const path = c.req.path;
    if (
      path === "/api/notifications/stream" ||
      c.res.headers.has("Content-Encoding") ||
      !c.req.header("accept-encoding")?.includes("gzip")
    ) {
      return;
    }
    const contentType = c.res.headers.get("Content-Type") ?? "";
    if (!contentType.includes("application/json")) return;
    const raw = new Uint8Array(await c.res.arrayBuffer());
    if (raw.byteLength < 1024) {
      c.res = new Response(raw, {
        status: c.res.status,
        headers: c.res.headers,
      });
      return;
    }
    const compressed = Bun.gzipSync(raw);
    const headers = new Headers(c.res.headers);
    headers.set("Content-Encoding", "gzip");
    headers.set("Vary", "Accept-Encoding");
    headers.set("Content-Length", String(compressed.byteLength));
    c.res = new Response(compressed, {
      status: c.res.status,
      headers,
    });
  });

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

  // ==================== MOBILE APK INSTALL & DOWNLOAD ====================

  const checkRemoteForWeb = (c: {
    req: {
      header: (name: string) => string | undefined;
      query: (name: string) => string | undefined;
    };
  }) => {
    const remoteIp =
      c.req.header("x-agente-remote-ip") ??
      c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
      "127.0.0.1";
    return authorizeRemoteRequest({
      remoteIp,
      authHeader: c.req.header("authorization"),
      queryToken: c.req.query("token"),
      config: deps.store.getConfig(),
    });
  };

  app.get("/mobile", (c) => {
    const auth = checkRemoteForWeb(c);
    if (!auth.ok) {
      return c.html(
        `<!doctype html><html lang="es"><body style="font-family:system-ui;padding:32px;max-width:420px;margin:auto;color:#18181b"><h2>Acceso restringido</h2><p>${escapeHtml(auth.reason ?? "Escanea nuevamente el QR desde Ajustes en tu PC.")}</p></body></html>`,
        auth.status ?? 401,
      );
    }
    const config = deps.store.getConfig();
    const remote = buildRemoteAccessInfo(
      config,
      deps.runtime.port,
      deps.runtime.apkPath,
    );
    const reqUrl = new URL(c.req.url);
    const baseUrl = remote.tailscaleUrl ?? `${reqUrl.protocol}//${reqUrl.host}`;
    return c.html(
      renderMobileInstallHtml({
        botName: config.name,
        baseUrl,
        token: config.remoteToken,
        apkAvailable: remote.apkAvailable,
        apkSizeBytes: remote.apkSizeBytes,
      }),
    );
  });

  app.get("/download/agente-proactivo.apk", (c) => {
    const auth = checkRemoteForWeb(c);
    if (!auth.ok) {
      return c.json({ error: auth.reason }, auth.status ?? 401);
    }
    const apkPath = deps.runtime.apkPath;
    if (!apkPath || !existsSync(apkPath)) {
      return c.json(
        { error: "APK no compilado todavía. Ejecuta: bun run build:android" },
        404,
      );
    }
    const file = Bun.file(apkPath);
    return new Response(file, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.android.package-archive",
        "Content-Disposition": 'attachment; filename="agente-proactivo.apk"',
        "Content-Length": String(file.size),
        "Cache-Control": "no-store",
      },
    });
  });

  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      service: "agente-proactivo-daemon",
      port: deps.runtime.port,
      demoMode: deps.runtime.demoMode,
    }),
  );

  app.get("/api/snapshot", (c) => c.json(createSnapshot(deps, trustedSurface(c.req.header("origin")))));

  const missions = deps.orchestrator.missions;
  app.use("/api/preferences", async (c, next) => {
    if (!trustedSurface(c.req.header("origin")))
      return c.json({ error: "Origen no permitido." }, 403);
    await next();
  });
  app.get("/api/preferences", (c) => c.json(deps.store.preferences.snapshot()));
  app.post("/api/preferences", async (c) => {
    try {
      return c.json(deps.store.preferences.change(await c.req.json()));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Preferencia inválida." }, 400);
    }
  });
  app.use("/api/missions/*", async (c, next) => {
    if (c.req.method !== "GET" && !trustedSurface(c.req.header("origin")))
      return c.json({ error: "Origen no permitido para operar misiones." }, 403);
    await next();
  });
  app.get("/api/missions/:id/solutions", (c) => {
    try {
      const m = missions.get(c.req.param("id"));
      return c.json(m.repo && m.watchId ? missions.deliveries.solutions.list(m.repo) : []);
    } catch {
      return c.json({ error: "Misión no encontrada." }, 404);
    }
  });
  app.delete("/api/missions/:id/solutions/:solution", (c) => {
    try {
      const m = missions.get(c.req.param("id"));
      if (
        m.repo &&
        m.watchId &&
        missions.deliveries.solutions.forget(m.repo, c.req.param("solution"))
      )
        return c.json({ ok: true });
    } catch {}
    return c.json({ error: "Solución no encontrada." }, 404);
  });
  app.post("/api/missions/:id/delivery", async (c) => {
    try {
      const request=await c.req.json();
      return c.json(missions.deliveries.start(c.req.param("id"),request),202);
    } catch(err) {
      return c.json({error:err instanceof Error?err.message:"Entrega inválida."},409);
    }
  });
  app.get("/api/missions", (c) => c.json(missions.list()));
  app.post("/api/missions/sequence", async (c) => {
    try {
      return c.json(missions.createSequence(await c.req.json()), 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Secuencia inválida." }, 400);
    }
  });
  app.get("/api/planning/day", (c) => {
    try {
      return c.json(planDay(deps.store, Number(c.req.query("offset") ?? 0)));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Día inválido." }, 400);
    }
  });
  app.post("/api/planning/day", async (c) => {
    if (!trustedSurface(c.req.header("origin")))
      return c.json({ error: "Origen no permitido." }, 403);
    try {
      return c.json(
        planDay(deps.store, Number(c.req.query("offset") ?? 0), new Date(), await c.req.json()),
      );
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Plan inválido." }, 400);
    }
  });
  app.get("/api/performance", (c) => {
    try {
      return c.json(report(deps.store, Number(c.req.query("days") ?? 7)));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Período inválido." }, 400);
    }
  });
  app.post("/api/performance", async (c) => {
    if (!trustedSurface(c.req.header("origin")))
      return c.json({ error: "Origen no permitido." }, 403);
    try {
      const days = Number(c.req.query("days") ?? 7);
      if (![1, 7, 30].includes(days)) throw new Error("Período inválido.");
      performanceSettings(deps.store, await c.req.json());
      return c.json(report(deps.store, days));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Ajustes inválidos." }, 400);
    }
  });
  app.post("/api/missions", async (c) => {
    try {
      return c.json(missions.create(await c.req.json()), 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Misión inválida." }, 400);
    }
  });
  app.post("/api/missions/:id", async (c) => {
    try {
      const body = await c.req.json();
      return c.json(missions.control(c.req.param("id"), body.action, body));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Acción inválida." }, 400);
    }
  });

  const proactive = deps.orchestrator.proactivity;
  app.post("/api/proactivity/opportunities/scan", (c) => {
    proactive.opportunities.scan(new Date(), true);
    return c.json(proactive.opportunities.list());
  });
  app.post("/api/proactivity/opportunities/:id", async (c) => {
    try {
      const { action } = await c.req.json();
      return c.json(proactive.opportunities.decide(c.req.param("id"), action));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Oportunidad inválida." }, 400);
    }
  });
  app.get("/api/proactivity", (c) => c.json(proactive.snapshot()));
  app.post("/api/proactivity/rules/simulate", async (c) => {
    try {
      const { rule, title, detail } = await c.req.json();
      if (typeof title !== "string" || !title.trim())
        throw new Error("Escribí un evento de prueba.");
      return c.json(
        simulate(validateRule(rule), { title, detail: typeof detail === "string" ? detail : "" }),
      );
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Simulación inválida." }, 400);
    }
  });
  app.post("/api/proactivity/rules", async (c) => {
    if (!trustedSurface(c.req.header("origin"))) return c.json({error:"Origen no permitido."},403);
    try {
      const body = await c.req.json();
      const id = proactive.saveRule(
        body,
        body.enabled === true,
        typeof body.id === "string" ? body.id : undefined,
      );
      return c.json({ id });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Regla inválida." }, 400);
    }
  });
  app.delete("/api/proactivity/rules/:id", (c) => {
    proactive.removeRule(c.req.param("id"));
    return c.json({ ok: true });
  });
  app.patch("/api/proactivity/focus", async (c) => {
    try {
      const patch = await c.req.json();
      proactive.attention.configure(patch, patch.reset === true);
      return c.json(proactive.attention.settings);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Configuración inválida." }, 400);
    }
  });
  app.post("/api/proactivity/commitments", async (c) => {
    try {
      const body = await c.req.json();
      if (typeof body.title !== "string" || !["promise", "waiting"].includes(body.kind))
        throw new Error("Compromiso inválido.");
      const id = proactive.commitments.add(
        {
          title: body.title,
          kind: body.kind,
          sourceRef: `manual:${randomUUID()}`,
          origin: "manual",
          dueAt: body.dueAt,
        },
        true,
      );
      return c.json({ id });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Compromiso inválido." }, 400);
    }
  });
  app.post("/api/proactivity/commitments/:id", async (c) => {
    try {
      const { operation, dueAt } = await c.req.json();
      proactive.commitments.update(c.req.param("id"), operation, dueAt);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Operación inválida." }, 400);
    }
  });

  app.patch("/api/config", async (c) => {
    const patch = (await c.req.json()) as Partial<BotConfig>;
    const updated = deps.store.updateConfig(patch);
    if (patch.paused === true) missions.pauseAll();
    const remote = buildRemoteAccessInfo(updated, deps.runtime.port, deps.runtime.apkPath);
    deps.events.emit({ type: "config.updated", data: updated });
    deps.events.emit({
      type: "remote.updated",
      data: remote,
    });
    deps.events.emit({
      type: "mood.changed",
      data: { mood: deps.orchestrator.getMood() },
    });
    deps.orchestrator.emitRuntimeState();
    return c.json({
      config: updated,
      remote,
    });
  });

  app.post("/api/config/rotate-token", (c) => {
    const updated = deps.store.rotateRemoteToken();
    const remote = buildRemoteAccessInfo(
      updated,
      deps.runtime.port,
      deps.runtime.apkPath,
    );
    deps.events.emit({ type: "config.updated", data: updated });
    deps.events.emit({ type: "remote.updated", data: remote });
    return c.json({ config: updated, remote });
  });

  // ==================== RUNTIME & GOVERNANCE ====================

  app.get("/api/runtime", (c) => c.json(deps.orchestrator.getRuntimeState()));

  app.post("/api/runtime/kill-switch", (c) => {
    const res = deps.orchestrator.activateKillSwitch();
    return c.json(res);
  });

  app.post("/api/runtime/resume", (c) => {
    const config = deps.orchestrator.resumeFromKillSwitch();
    return c.json({ config, runtime: deps.orchestrator.getRuntimeState() });
  });

  app.delete("/api/runtime/queue/orchestrator/:id", (c) => {
    const ok = deps.orchestrator.cancelQueuedOrchestratorMessage(c.req.param("id"));
    return c.json({ ok, runtime: deps.orchestrator.getRuntimeState() });
  });

  app.delete("/api/runtime/queue/threads/:threadId/:id", (c) => {
    const ok = deps.orchestrator.cancelQueuedThreadMessage(
      c.req.param("threadId"),
      c.req.param("id"),
    );
    return c.json({ ok, runtime: deps.orchestrator.getRuntimeState() });
  });

  // ==================== DYNAMIC MODEL CATALOGS ====================

  app.get("/api/models", (c) => c.json(deps.models.getCatalogs()));

  app.post("/api/models/refresh", async (c) => {
    const catalogs = await deps.models.refreshAll();
    const reconciled = deps.store.reconcileConfigWithCatalogs(catalogs);
    if (reconciled) {
      deps.events.emit({ type: "config.updated", data: reconciled });
    }
    deps.events.emit({ type: "models.updated", data: catalogs });
    return c.json({
      models: catalogs,
      config: reconciled ?? deps.store.getConfig(),
    });
  });

  // ==================== GOALS ====================

  app.get("/api/goals", (c) => c.json(deps.store.listGoals()));

  app.post("/api/goals", async (c) => {
    const body = (await c.req.json()) as {
      title?: string;
      description?: string;
      successCriteria?: string;
      domain?: LifeDomain;
      repo?: string | null;
      cadenceMinutes?: number;
    };
    const title = body.title?.trim();
    if (!title) return c.json({ error: "title requerido" }, 400);

    const created = deps.store.createGoal({
      title,
      description: body.description,
      successCriteria: body.successCriteria,
      domain:
        body.domain && isLifeDomain(body.domain) ? body.domain : undefined,
      repo: body.repo,
      cadenceMinutes: body.cadenceMinutes,
    });
    deps.events.emit({ type: "goals.updated", data: deps.store.listGoals() });
    return c.json(created, 201);
  });

  app.patch("/api/goals/:id", async (c) => {
    const body = (await c.req.json()) as Partial<{
      title: string;
      description: string;
      successCriteria: string;
      domain: LifeDomain;
      repo: string | null;
      status: GoalStatus;
      progressNote: string;
      cadenceMinutes: number;
    }>;
    const updated = deps.store.updateGoal(c.req.param("id"), body);
    if (!updated) return c.json({ error: "Objetivo no encontrado" }, 404);
    deps.events.emit({ type: "goals.updated", data: deps.store.listGoals() });
    return c.json(updated);
  });

  app.delete("/api/goals/:id", (c) => {
    const ok = deps.store.deleteGoal(c.req.param("id"));
    if (!ok) return c.json({ error: "Objetivo no encontrado" }, 404);
    deps.events.emit({ type: "goals.updated", data: deps.store.listGoals() });
    return c.json({ ok: true });
  });

  app.post("/api/goals/:id/run", async (c) => {
    const goal = deps.store.getGoal(c.req.param("id"));
    if (!goal) return c.json({ error: "Objetivo no encontrado" }, 404);
    const now = new Date();
    const nextCheckAt =
      goal.cadenceMinutes > 0 && goal.status === "active"
        ? new Date(now.getTime() + goal.cadenceMinutes * 60_000).toISOString()
        : goal.nextCheckAt;
    deps.store.updateGoal(goal.id, {
      lastCheckedAt: now.toISOString(),
      nextCheckAt,
    });
    deps.events.emit({ type: "goals.updated", data: deps.store.listGoals() });
    await deps.orchestrator.handleGoalReview(goal, "manual");
    return c.json({ ok: true, goal: deps.store.getGoal(goal.id) });
  });

  // ==================== PERSONAL INBOX TASKS ====================

  app.get("/api/tasks", (c) => c.json(deps.store.listTasks()));

  app.post("/api/tasks", async (c) => {
    const body = (await c.req.json()) as {
      title?: string;
      notes?: string;
      domain?: LifeDomain;
      priority?: TaskPriority;
      dueAt?: string | null;
    };
    const title = body.title?.trim();
    if (!title) return c.json({ error: "title requerido" }, 400);
    const dueAt =
      body.dueAt && body.dueAt.trim()
        ? resolveRelativeOrIsoTime(body.dueAt) ?? body.dueAt.trim()
        : null;
    const created = deps.store.createTask({
      title,
      notes: body.notes,
      domain: body.domain && isLifeDomain(body.domain) ? body.domain : "personal",
      priority:
        body.priority && isTaskPriority(body.priority)
          ? body.priority
          : undefined,
      dueAt,
      source: "user",
    });
    if (
      body.priority === created.priority &&
      trustedSurface(c.req.header("origin")) &&
      !deps.store.getConfig().paused
    )
      deps.store.preferences.observePriority(created);
    deps.events.emit({ type: "tasks.updated", data: deps.store.listTasks() });
    return c.json(created, 201);
  });

  app.patch("/api/tasks/:id", async (c) => {
    const body = (await c.req.json()) as Partial<{
      title: string;
      notes: string;
      domain: LifeDomain;
      priority: TaskPriority;
      status: TaskStatus;
      dueAt: string | null;
    }>;
    const dueAt =
      body.dueAt === undefined
        ? undefined
        : body.dueAt === null || body.dueAt.trim() === ""
          ? null
          : resolveRelativeOrIsoTime(body.dueAt) ?? body.dueAt.trim();
    const prior = deps.store.getTask(c.req.param("id"));
    const updated = deps.store.updateTask(c.req.param("id"), {
      title: body.title,
      notes: body.notes,
      domain: body.domain && isLifeDomain(body.domain) ? body.domain : undefined,
      priority:
        body.priority && isTaskPriority(body.priority)
          ? body.priority
          : undefined,
      status: body.status && isTaskStatus(body.status) ? body.status : undefined,
      dueAt,
    });
    if (!updated) return c.json({ error: "Pendiente no encontrado" }, 404);
    if (
      body.priority === updated.priority &&
      prior?.priority !== updated.priority &&
      trustedSurface(c.req.header("origin")) &&
      !deps.store.getConfig().paused
    )
      deps.store.preferences.observePriority(updated);
    deps.events.emit({ type: "tasks.updated", data: deps.store.listTasks() });
    return c.json(updated);
  });

  app.delete("/api/tasks/:id", (c) => {
    const ok = deps.store.deleteTask(c.req.param("id"));
    if (!ok) return c.json({ error: "Pendiente no encontrado" }, 404);
    deps.events.emit({ type: "tasks.updated", data: deps.store.listTasks() });
    return c.json({ ok: true });
  });

  // ==================== CONNECTORS & PERSONAL CONTEXT ====================

  app.get("/api/connectors", (c) =>
    c.json({
      connectors: deps.store.listConnectors(),
      personalContext: deps.store.getPersonalContextSnapshot(),
    }),
  );

  app.patch("/api/connectors/:id", async (c) => {
    const rawId = c.req.param("id");
    if (!isConnectorId(rawId)) {
      return c.json({ error: "Conector inválido" }, 400);
    }
    const body = (await c.req.json()) as Partial<{
      enabled: boolean;
      transport: ConnectorTransport;
      syncIntervalMs: number;
      config: Partial<ConnectorConfig>;
    }>;
    const updated = deps.store.updateConnector(rawId, {
      enabled: body.enabled,
      transport:
        body.transport && isConnectorTransport(body.transport)
          ? body.transport
          : undefined,
      syncIntervalMs: body.syncIntervalMs,
      config: body.config,
    });
    if (!updated) return c.json({ error: "Conector no encontrado" }, 404);
    deps.events.emit({
      type: "connectors.updated",
      data: deps.store.listConnectors(),
    });
    return c.json(updated);
  });

  app.post("/api/connectors/:id/sync", async (c) => {
    const rawId = c.req.param("id");
    if (!isConnectorId(rawId)) {
      return c.json({ error: "Conector inválido" }, 400);
    }
    if (!deps.connectors) {
      return c.json({ error: "Gestor de conectores no disponible" }, 503);
    }
    const updated = await deps.connectors.syncConnector(rawId, {
      trigger: "manual",
    });
    return c.json({
      connector: updated,
      personalContext: deps.store.getPersonalContextSnapshot(),
    });
  });

  app.post("/api/connectors/sync-all", async (c) => {
    if (!deps.connectors) {
      return c.json({ error: "Gestor de conectores no disponible" }, 503);
    }
    const connectors = await deps.connectors.syncAllEnabled({
      trigger: "manual",
    });
    return c.json({
      connectors,
      personalContext: deps.store.getPersonalContextSnapshot(),
    });
  });

  app.post("/api/connectors/briefing", async (c) => {
    await deps.orchestrator.handleDailyBriefing("manual");
    return c.json({ ok: true });
  });

  // ==================== MCP BRIDGE SERVERS ====================

  app.get("/api/mcp", (c) => c.json(deps.store.listMcpServers()));

  app.post("/api/mcp", async (c) => {
    const body = (await c.req.json()) as {
      name?: string;
      transport?: McpTransport;
      url?: string | null;
      command?: string | null;
      args?: string[];
      headers?: Record<string, string>;
      enabled?: boolean;
      autoApproveReadOnly?: boolean;
    };
    const name = body.name?.trim();
    const transport: McpTransport =
      body.transport && isMcpTransport(body.transport)
        ? body.transport
        : body.url
          ? "http"
          : "stdio";
    if (!name) return c.json({ error: "name requerido" }, 400);
    if (transport === "http" && !body.url?.trim()) {
      return c.json({ error: "url requerida para servidor MCP HTTP" }, 400);
    }
    if (transport === "stdio" && !body.command?.trim()) {
      return c.json({ error: "command requerido para servidor MCP stdio" }, 400);
    }

    const created = deps.store.createMcpServer({
      name,
      transport,
      url: body.url?.trim() || null,
      command: body.command?.trim() || null,
      args: Array.isArray(body.args) ? body.args.map(String) : [],
      headers: body.headers ?? {},
      enabled: body.enabled !== false,
      autoApproveReadOnly: body.autoApproveReadOnly !== false,
    });
    deps.events.emit({ type: "mcp.updated", data: deps.store.listMcpServers() });
    if (deps.connectors && created.enabled) {
      void deps.connectors.refreshMcpServer(created.id);
    }
    return c.json(created, 201);
  });

  app.patch("/api/mcp/:id", async (c) => {
    const body = (await c.req.json()) as Partial<{
      name: string;
      url: string | null;
      command: string | null;
      args: string[];
      headers: Record<string, string>;
      enabled: boolean;
      autoApproveReadOnly: boolean;
    }>;
    const updated = deps.store.updateMcpServer(c.req.param("id"), body);
    if (!updated) return c.json({ error: "Servidor MCP no encontrado" }, 404);
    deps.events.emit({ type: "mcp.updated", data: deps.store.listMcpServers() });
    return c.json(updated);
  });

  app.delete("/api/mcp/:id", (c) => {
    const ok = deps.store.deleteMcpServer(c.req.param("id"));
    if (!ok) return c.json({ error: "Servidor MCP no encontrado" }, 404);
    deps.events.emit({ type: "mcp.updated", data: deps.store.listMcpServers() });
    return c.json({ ok: true });
  });

  app.post("/api/mcp/discover", async (c) => {
    if (!deps.connectors) {
      return c.json({ error: "MCP Bridge no disponible" }, 503);
    }
    const discovered = await deps.connectors.discoverLocalMcp();
    return c.json({ discovered });
  });

  app.post("/api/mcp/sync-agy", async (c) => {
    if (!deps.connectors) {
      return c.json({ error: "MCP Bridge no disponible" }, 503);
    }
    const servers = await deps.connectors.syncAgyMcpServers();
    return c.json({ servers });
  });

  app.post("/api/mcp/import", async (c) => {
    const body = (await c.req.json()) as {
      name?: string;
      transport?: McpTransport;
      url?: string | null;
      command?: string | null;
      args?: string[];
    };
    const name = body.name?.trim();
    if (!name) return c.json({ error: "name requerido" }, 400);
    const existing = deps.store.findMcpServerByName(name);
    if (existing) {
      return c.json(existing, 200);
    }
    const transport: McpTransport =
      body.transport && isMcpTransport(body.transport)
        ? body.transport
        : body.url
          ? "http"
          : "stdio";
    const created = deps.store.createMcpServer({
      name,
      transport,
      url: body.url ?? null,
      command: body.command ?? null,
      args: Array.isArray(body.args) ? body.args.map(String) : [],
      enabled: true,
      autoApproveReadOnly: true,
    });
    deps.events.emit({ type: "mcp.updated", data: deps.store.listMcpServers() });
    const refreshed = deps.connectors
      ? (await deps.connectors.refreshMcpServer(created.id)) ?? created
      : created;
    return c.json(refreshed, 201);
  });

  app.post("/api/mcp/:id/refresh", async (c) => {
    if (!deps.connectors) {
      return c.json({ error: "MCP Bridge no disponible" }, 503);
    }
    const updated = await deps.connectors.refreshMcpServer(c.req.param("id"));
    if (!updated) return c.json({ error: "Servidor MCP no encontrado" }, 404);
    return c.json(updated);
  });

  app.post("/api/mcp/:id/call", async (c) => {
    if (!deps.connectors) {
      return c.json({ error: "MCP Bridge no disponible" }, 503);
    }
    const body = (await c.req.json()) as {
      tool?: string;
      args?: Record<string, unknown>;
    };
    const tool = body.tool?.trim();
    if (!tool) return c.json({ error: "tool requerida" }, 400);
    const res = await deps.connectors.callMcpTool(
      c.req.param("id"),
      tool,
      body.args ?? {},
    );
    return c.json(res, res.ok ? 200 : 400);
  });

  // ==================== PERSISTED NOTIFICATIONS & SSE STREAM ====================

  app.post("/api/notifications/:id/details", async (c) => {
    const { key } = await c.req.json();
    const detail = proactive.attention.details(Number(c.req.param("id")), key);
    if (!detail) return c.json({ error: "Aviso vencido o de otro dispositivo." }, 404);
    return c.json(detail);
  });
  app.post("/api/notifications/:id/action", async (c) => {
    try {
      const { key, action } = await c.req.json();
      await deps.orchestrator.actOnNotification(Number(c.req.param("id")), key, action);
      return c.json({ ok: true });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "No se pudo realizar la acción." },
        409,
      );
    }
  });
  app.post("/api/notifications/:id/feedback", async (c) => {
    try {
      const { value } = await c.req.json();
      if (value !== "useful" && value !== "later") throw new Error("Valoración inválida.");
      proactive.attention.feedback(Number(c.req.param("id")), value);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Aviso inválido." }, 400);
    }
  });

  app.get("/api/notifications", (c) => {
    const since = Number(c.req.query("since") || 0);
    const limit = Number(c.req.query("limit") || 40);
    return c.json(deps.store.listNotificationsSince(since, limit));
  });

  app.get("/api/notifications/stream", (c) => {
    const sinceParam = c.req.query("since");
    const lastEventIdHeader = c.req.header("last-event-id");
    const since = Number(sinceParam ?? lastEventIdHeader ?? 0) || 0;
    const encoder = new TextEncoder();

    let unsub: (() => void) | null = null;
    let keepalive: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (keepalive) {
        clearInterval(keepalive);
        keepalive = null;
      }
      if (unsub) {
        unsub();
        unsub = null;
      }
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const sendFrame = (text: string) => {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup();
          }
        };

        const sendNotification = (n: {
          id?: number;
          title: string;
          body: string;
          kind?: string;
          threadId?: string;
          createdAt?: string;
        }) => {
          const idPart = n.id !== undefined ? `id: ${n.id}\n` : "";
          sendFrame(`${idPart}event: notification\ndata: ${JSON.stringify(n)}\n\n`);
        };

        // Initial handshake + catch-up of missed notifications since `since`
        const backlog = deps.store.listNotificationsSince(since, 50);
        sendFrame(
          `event: ready\ndata: ${JSON.stringify({ latestId: backlog.latestId })}\n\n`,
        );
        for (const item of backlog.notifications) {
          sendNotification(item);
        }

        unsub = deps.events.subscribe((ev) => {
          if (ev.type === "notification") {
            sendNotification(ev.data);
          }
        });

        keepalive = setInterval(() => {
          sendFrame(": keepalive\n\n");
        }, 45_000);

        c.req.raw.signal?.addEventListener(
          "abort",
          () => {
            cleanup();
            try {
              controller.close();
            } catch {
              // already closed
            }
          },
          { once: true },
        );
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  });

  // ==================== PENDING APPROVALS ====================

  app.get("/api/approvals", (c) => c.json(deps.store.listPendingActions()));

  app.post("/api/approvals/:id/approve", async (c) => {
    try {
      const updated = await deps.orchestrator.approvePendingAction(
        c.req.param("id"),
      );
      return c.json(updated);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.post("/api/approvals/:id/reject", (c) => {
    try {
      const updated = deps.orchestrator.rejectPendingAction(c.req.param("id"));
      return c.json(updated);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        404,
      );
    }
  });

  // ==================== SCHEDULES ====================

  app.get("/api/schedules", (c) => c.json(deps.store.listSchedules()));

  app.post("/api/schedules", async (c) => {
    const body = (await c.req.json()) as {
      title?: string;
      kind?: ScheduleKind;
      action?: ScheduleAction;
      prompt?: string;
      cronExpr?: string | null;
      runAt?: string | null;
      goalId?: string | null;
    };
    const title = body.title?.trim();
    if (!title) return c.json({ error: "title requerido" }, 400);

    const kind: ScheduleKind =
      body.kind ?? (body.cronExpr?.trim() ? "cron" : "once");
    const nextRunAt =
      kind === "cron" && body.cronExpr
        ? computeNextCronRun(body.cronExpr)
        : body.runAt
          ? resolveRelativeOrIsoTime(body.runAt)
          : null;

    if (!nextRunAt) {
      return c.json(
        {
          error:
            kind === "cron"
              ? "Expresión cron inválida (usa 5 campos: min hora día mes dow)"
              : "Fecha/delay inválido (usa +15m, +2h, +1d o ISO)",
        },
        400,
      );
    }

    const created = deps.store.createSchedule({
      title,
      kind,
      action: body.action ?? "orchestrator_prompt",
      prompt: body.prompt ?? title,
      cronExpr: kind === "cron" ? body.cronExpr?.trim() ?? null : null,
      nextRunAt,
      enabled: true,
      createdBy: "user",
      goalId: body.goalId ?? null,
    });
    deps.events.emit({
      type: "schedules.updated",
      data: deps.store.listSchedules(),
    });
    return c.json(created, 201);
  });

  app.patch("/api/schedules/:id", async (c) => {
    const cur = deps.store.getSchedule(c.req.param("id"));
    if (!cur) return c.json({ error: "Schedule no encontrado" }, 404);
    const body = (await c.req.json()) as Partial<{
      title: string;
      prompt: string;
      cronExpr: string | null;
      enabled: boolean;
    }>;

    let nextRunAt = cur.nextRunAt;
    const nextCron =
      body.cronExpr !== undefined ? body.cronExpr : cur.cronExpr;
    if (cur.kind === "cron" && nextCron && (body.cronExpr !== undefined || body.enabled === true)) {
      const computed = computeNextCronRun(nextCron);
      if (!computed) {
        return c.json({ error: "Expresión cron inválida" }, 400);
      }
      nextRunAt = computed;
    }

    const updated = deps.store.updateSchedule(cur.id, {
      ...body,
      nextRunAt,
    });
    deps.events.emit({
      type: "schedules.updated",
      data: deps.store.listSchedules(),
    });
    return c.json(updated);
  });

  app.delete("/api/schedules/:id", (c) => {
    const ok = deps.store.deleteSchedule(c.req.param("id"));
    if (!ok) return c.json({ error: "Schedule no encontrado" }, 404);
    deps.events.emit({
      type: "schedules.updated",
      data: deps.store.listSchedules(),
    });
    return c.json({ ok: true });
  });

  app.post("/api/schedules/:id/run", async (c) => {
    const updated = await deps.scheduler.runScheduleNow(c.req.param("id"));
    if (!updated) return c.json({ error: "Schedule no encontrado" }, 404);
    return c.json(updated);
  });

  // ==================== MEMORY & DREAMING ====================

  app.get("/api/memory", (c) => c.json(deps.memory.listFiles()));

  app.put("/api/memory/:name", async (c) => {
    const name = c.req.param("name");
    if (!isMemoryFileName(name)) {
      return c.json({ error: "Archivo de memoria no permitido" }, 400);
    }
    const body = (await c.req.json()) as { content?: string };
    if (typeof body.content !== "string") {
      return c.json({ error: "content requerido" }, 400);
    }
    const updated = deps.memory.writeFile(name, body.content);
    deps.events.emit({ type: "memory.updated", data: deps.memory.listFiles() });
    return c.json(updated);
  });

  app.post("/api/memory/dream", async (c) => {
    const res = await deps.dreaming.runDream({ trigger: "manual", force: true });
    return c.json({
      ...res,
      memory: deps.memory.listFiles(),
      runtime: deps.orchestrator.getRuntimeState(),
    });
  });

  // ==================== OBSERVABILITY TRACES ====================

  app.get("/api/traces", (c) => {
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") || 50)));
    return c.json(deps.store.listTraces(limit));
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
      if (deps.github) {
        if (!body.spec.includes("/")) {
          await deps.github.getProfile();
        }
        const resolved = deps.github.resolveRepoSpec(body.spec);
        repo = resolved.repo ?? "";
        if (resolved.prNumber !== null) prNumber = resolved.prNumber;
      } else {
        const [repoPart, prPart] = body.spec.trim().split("#");
        repo = repoPart.trim();
        if (prPart) {
          const parsed = Number.parseInt(prPart, 10);
          if (!Number.isNaN(parsed)) prNumber = parsed;
        }
      }
    } else if (repo && !repo.includes("/") && deps.github) {
      await deps.github.getProfile();
      repo = deps.github.resolveRepoSpec(repo).repo ?? repo;
    }

    if (!repo || !repo.includes("/")) {
      return c.json(
        { error: "Usa el formato owner/repo, repo (con gh activo) o owner/repo#123" },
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
    const surface = parseSurfaceHeader(c.req.header("x-agente-surface"));
    const wait = c.req.query("wait") === "1";
    const result = await deps.orchestrator.handleOrchestratorMessage(text, {
      surface,
      wait,
      learnPreferences: trustedSurface(c.req.header("origin")),
    });
    return c.json(result, 201);
  });

  app.post("/api/orchestrator/decisions/:messageId", async (c) => {
    const updated = await deps.orchestrator.handleDecision(
      c.req.param("messageId"),
    );
    if (!updated) return c.json({ error: "Decisión no encontrada" }, 404);
    return c.json(updated);
  });

  app.post("/api/orchestrator/decisions/:messageId/reject", async (c) => {
    const updated = await deps.orchestrator.rejectDecision(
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
    const body = (await c.req.json().catch(() => ({}))) as {
      title?: string;
      goalId?: string | null;
    };
    const thread = deps.orchestrator.createManualThread(body.title, body.goalId);
    return c.json(thread, 201);
  });

  app.patch("/api/threads/:id", async (c) => {
    const id = c.req.param("id");
    if (missions.owns(id)) return c.json({ error: "La misión está usando este hilo." }, 409);
    const body = (await c.req.json()) as {
      provider?: ProviderId;
      model?: string;
      effort?: EffortLevel;
      status?: "running" | "done" | "cancelled";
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
    const surface = parseSurfaceHeader(c.req.header("x-agente-surface"));
    try {
      const updated = await deps.orchestrator.handleThreadMessage(id, text, {
        provider: body.provider,
        model: body.model,
        effort: body.effort,
        surface,
      });
      return c.json(updated, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        404,
      );
    }
  });

  app.post("/api/threads/:id/cancel", (c) => {
    if (!missions.canStop(c.req.param("id"))) return c.json({ error: "El intento ya finalizó." }, 409);
    const updated = deps.orchestrator.cancelThread(c.req.param("id"));
    if (!updated) return c.json({ error: "Hilo no encontrado" }, 404);
    return c.json(updated);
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
