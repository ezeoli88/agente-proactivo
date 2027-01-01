import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isTailscaleIpv4 } from "../src/config";
import {
  buildGmailTriagePrompt,
  parseMailEvidence,
  checkCliEnvelopeErrors,
  detectCalendarAlerts,
  detectGmailAlerts,
} from "../src/connectors/google-bridge";
import {
  detectCalendarConflicts,
  parseIcsEvents,
} from "../src/connectors/ics-parser";
import { ConnectorManager } from "../src/connectors/manager";
import {
  inferToolReadOnly,
  parseAgyMcpListOutput,
  parseAgyPluginListOutput,
} from "../src/connectors/mcp-client";
import { Store } from "../src/db";
import { Proactivity } from "../src/runtime/proactivity";
import { inQuietHours } from "../src/runtime/attention";
import { EventHub } from "../src/events";
import { GitHubIdentityService } from "../src/github/identity";
import {
  detectPrChanges,
  reviewNotes,
  GitHubPoller,
  type PrSnapshot,
} from "../src/github/poller";
import { DreamingEngine, parseMemoryUpdates } from "../src/memory/dreaming";
import { MemoryStore } from "../src/memory/store";
import {
  buildMcpContinuationPrompt,
  isAllowedApprovalCommand,
  Orchestrator,
  parseOrchestratorDirectives,
  sanitizeStreamingOrchestratorText,
} from "../src/orchestrator";
import {
  ModelRegistry,
  parseAgyModelsOutput,
  parseClaudeCatalogCacheJson,
  parseClaudeInitializeOutput,
  parseCodexModelsJson,
  parseOpenCodeModelsOutput,
} from "../src/runner/models";
import { buildProviderCommand, parseStreamLine } from "../src/runner/providers";
import {
  AgentScheduler,
  computeNextCronRun,
  resolveRelativeOrIsoTime,
} from "../src/runtime/scheduler";
import { authorizeRemoteRequest, createHttpApp } from "../src/server";

function makeTestEnv() {
  const tempDir = mkdtempSync(join(tmpdir(), "agente-test-"));
  const fakeApk = join(tempDir, "agente-proactivo.apk");
  writeFileSync(fakeApk, "PK\x03\x04fake-apk-payload");
  const store = new Store(":memory:");
  const events = new EventHub();
  const runtime = {
    port: 3742,
    dbPath: ":memory:",
    demoMode: true,
    worktreesRoot: join(tempDir, "wt"),
    orchestratorDir: join(tempDir, "orch"),
    memoryDir: join(tempDir, "memory"),
    apkPath: fakeApk,
  };
  const memory = new MemoryStore(runtime.memoryDir);
  const models = new ModelRegistry({ demoMode: true, useLocalCaches: false });
  const github = new GitHubIdentityService({
    demoMode: true,
    mockProfile: {
      authenticated: true,
      login: "ezeoli88",
      name: "Ezequiel",
      repos: [
        {
          nameWithOwner: "ezeoli88/agente-proactivo",
          name: "agente-proactivo",
          isPrivate: false,
          isArchived: false,
          pushedAt: "2026-12-29T17:00:00Z",
        },
        {
          nameWithOwner: "ezeoli88/app-fitness",
          name: "app-fitness",
          isPrivate: true,
          isArchived: false,
          pushedAt: "2026-12-18T16:41:00Z",
        },
        {
          nameWithOwner: "ezeoli88/old-archived",
          name: "old-archived",
          isPrivate: true,
          isArchived: true,
          pushedAt: "2024-01-01T00:00:00Z",
        },
      ],
      refreshedAt: "2026-12-29T17:00:00Z",
    },
  });
  const orchestrator = new Orchestrator(store, events, runtime, models, memory);
  const connectors = new ConnectorManager(store, events, runtime);
  connectors.attachHandlers({
    onCalendarAlert: (alert) => orchestrator.handleCalendarAlert(alert),
    onGmailAlert: (alert) => orchestrator.handleGmailAlert(alert),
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
    (ch) => orchestrator.handleGitHubChange(ch),
    () => {},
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
  orchestrator.attachServices({ dreaming, github, connectors });

  const app = createHttpApp({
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
  });

  const cleanup = () => {
    connectors.stop();
    orchestrator.activateKillSwitch();
    scheduler.stop();
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  };

  return {
    store,
    events,
    models,
    memory,
    dreaming,
    scheduler,
    orchestrator,
    connectors,
    poller,
    app,
    cleanup,
  };
}

describe("preferencias del usuario por HTTP", () => {
  test("control de origen, revisiones y valores cerrados", async () => {
    const { app, store, cleanup } = makeTestEnv();
    try {
      const bad = "https://ejemplo.invalid";
      const post = (body: unknown, origin = "https://appassets.androidplatform.net") =>
        app.request("/api/preferences", {
          method: "POST",
          headers: { origin, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      const start = { action: "learning", enabled: true, revision: "0" };
      expect((await app.request("/api/preferences", { headers: { origin: bad } })).status).toBe(
        403,
      );
      expect(
        await (await app.request("/api/snapshot", { headers: { origin: bad } })).json(),
      ).not.toHaveProperty("preferences");
      expect((await post(start, bad)).status).toBe(403);
      expect((await post(start)).status).toBe(200);
      expect((await post(start)).status).toBe(400);
      const prev = store.preferences.snapshot();
      for (const [key, value] of [
        ["length", "<app_action>"],
        ["priority.dev", "urgent"],
        ["priority.otracosa", "high"],
        ["duration.salud", "481"],
        ["duration.hogar", "-1"],
        ["tone", "constructor"],
        ["__proto__", "dev"],
        ["language", "toString"],
        ["emoji", false],
        ["priority.personal.extra", "high"],
      ]) {
        expect((await post({ action: "set", key, value, revision: prev.revision })).status).toBe(
          400,
        );
      }
      expect(store.preferences.snapshot()).toEqual(prev);
      expect(await (await app.request("/api/preferences")).json()).toEqual(prev);
    } finally {
      cleanup();
    }
  });

  test("mensajes del usuario y ediciones de prioridad actualizan las sesiones sin aprender de los valores automáticos", async () => {
    const { app, store, events, cleanup } = makeTestEnv();
    const changes: string[] = [];
    const off = events.subscribe((e) => {
      if (e.type === "preferences.updated") changes.push(e.data.revision);
    });
    const send = (url: string, data: unknown, method = "POST", origin = "tauri://localhost") =>
      app.request("/api/" + url, {
        method,
        headers: { "Content-Type": "application/json", origin },
        body: JSON.stringify(data),
      });
    try {
      await send("preferences", { action: "learning", enabled: true, revision: "0" });
      expect(
        (await send("orchestrator/messages?wait=1", { text: "Prefiero respuestas cortas" })).status,
      ).toBe(201);
      expect(store.preferences.promptContext()).toContain("Respuestas breves");
      const id = (
        (await (await send("tasks", { title: "Local", domain: "dev" })).json()) as { id: string }
      ).id;
      await send(
        "tasks",
        { title: "Externo", priority: "high", domain: "dev" },
        "POST",
        "https://ejemplo.invalid",
      );
      expect(store.preferences.snapshot().items).toHaveLength(1);
      await send("tasks/" + id, { priority: "high" }, "PATCH");
      await send("tasks/" + id, { priority: "high" }, "PATCH");
      expect(store.preferences.snapshot().items[1]).toMatchObject({
        key: "priority.dev",
        count: 1,
      });
      await send("tasks", { title: "Segundo", priority: "high", domain: "dev" });
      await send("tasks", { title: "Tercero", priority: "high", domain: "dev" });
      const { revision } = store.preferences.snapshot();
      const res = await send("preferences", { action: "confirm", key: "priority.dev", revision });
      expect(res.status).toBe(200);
      expect(await (await send("tasks", { title: "Nuevo", domain: "dev" })).json()).toMatchObject({
        priority: "high",
      });
      expect(
        await (await send("tasks", { title: "Excepción", domain: "dev", priority: "low" })).json(),
      ).toMatchObject({ priority: "low" });
      expect(changes).toHaveLength(6);
      expect(changes.at(-1)).toBe(store.preferences.snapshot().revision);
      store.updateConfig({ paused: true });
      await send("tasks", { title: "En pausa", domain: "finanzas", priority: "high" });
      expect(changes).toHaveLength(6);
    } finally {
      off();
      cleanup();
    }
  });
});

describe("automatizaciones propuestas y entregas", () => {
  test("una sugerencia semanal no crea tareas hasta activar el horario y se ejecuta una sola vez", async () => {
    const {store,orchestrator,app,cleanup}=makeTestEnv();
    try {
      for (const days of [7,14,21]) {
        const t=store.createTask({title:"Revisar entregas",source:"user"});
        const when=new Date();
        when.setDate(when.getDate()-days);
        store.db.query("UPDATE personal_tasks SET created_at=? WHERE id=?").run(when.toISOString(),t.id);
      }
      const scan=await app.request("/api/proactivity/opportunities/scan",{method:"POST"});
      const items=await scan.json() as {id:string}[];
      const res=await app.request("/api/proactivity/opportunities/"+items[0].id,{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"draft"}),
      });
      const {draftId}=await res.json() as {draftId:string};
      expect(store.getSchedule(draftId)?.enabled).toBe(false);
      expect(store.listTasks()).toHaveLength(3);
      const active=store.updateSchedule(draftId,{enabled:true})!;
      await orchestrator.handleScheduleExecution(active);
      await orchestrator.handleScheduleExecution(active);
      expect(store.listTasks()).toHaveLength(4);
      expect(store.listThreads()).toHaveLength(0);
    } finally {cleanup();}
  });

  test("no admite solicitar la entrega desde un sitio externo", async () => {
    const {app,cleanup}=makeTestEnv();
    try {
      const res=await app.request("/api/missions/test/delivery",{method:"POST",headers:{
        "Content-Type":"application/json",Origin:"https://example.org",
      },body:JSON.stringify({action:"verify"})});
      expect(res.status).toBe(403);
    } finally {cleanup();}
  });
});

describe("misiones por HTTP y cola de hilos", () => {
  test("el chat crea un borrador sin disparar hilos", async () => {
    const { orchestrator, store, cleanup } = makeTestEnv();
    try {
      await orchestrator.handleOrchestratorMessage("Creá una misión para comparar resultados");
      expect(orchestrator.missions.list()[0]?.status).toBe("draft");
      expect(orchestrator.missions.promptContext()).toContain("comparar resultados");
      expect(store.listThreads()).toHaveLength(0);
    } finally { cleanup(); }
  });

  test("una misión de prueba atraviesa ejecución, revisión y validación", async () => {
    const { app, store, orchestrator, cleanup } = makeTestEnv();
    try {
      const post = (path: string, body: object) => app.request("/api/missions" + path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const step = { title: "Analizar", criteria: "Incluir evidencia" };
      const res = await post("", { ...step, objective: "Probar", stages: [step] });
      expect(res.status).toBe(201);
      const { id } = await res.json() as { id: string };
      expect((await post("/" + id, { action: "start" })).ok).toBe(true);
      const engine = orchestrator.missions;
      for (let i=0; i<60 && engine.get(id).status === "running"; i++) await Bun.sleep(50);
      const result = engine.get(id);
      expect(result.status).toBe("done");
      expect(result.simulated).toBe(true);
      expect(result.runs.map(r => store.getThread(r.threadId)?.status)).toEqual(["done", "done", "done"]);
      expect((await post("/" + id, { action: "start" })).status).toBe(400);
    } finally { cleanup(); }
  });

  test("el interruptor global detiene la misión activa y la que espera cupo", async () => {
    const { store, orchestrator, cleanup } = makeTestEnv();
    try {
      store.updateConfig({ maxConcurrentThreads: 1 });
      const engine = orchestrator.missions;
      const step = { title: "Etapa", criteria: "Evidencia" };
      for (let i=0; i<2; i++) {
        const m = engine.create({ ...step, objective: "Prueba", stages: [step] });
        engine.control(m.id, "start");
      }
      orchestrator.activateKillSwitch();
      await Bun.sleep(370);
      for (const m of engine.list()) {
        expect(m.status).toBe("paused");
        expect(store.getThread(m.runs[0].threadId)?.status).toBe("cancelled");
      }
    } finally { cleanup(); }
  });
});

describe("config & security helpers", () => {
  test("detects Tailscale CGNAT IPv4 range 100.64.0.0/10", () => {
    expect(isTailscaleIpv4("100.84.12.9")).toBe(true);
    expect(isTailscaleIpv4("100.64.0.1")).toBe(true);
    expect(isTailscaleIpv4("100.127.255.254")).toBe(true);
    expect(isTailscaleIpv4("192.168.1.50")).toBe(false);
    expect(isTailscaleIpv4("100.128.0.1")).toBe(false);
  });

  test("enforces allowlist on approval commands", () => {
    expect(
      isAllowedApprovalCommand("gh pr merge 9 --repo ezeoli88/ui-kit --squash"),
    ).toBe(true);
    expect(isAllowedApprovalCommand("rm -rf /")).toBe(false);
    expect(
      isAllowedApprovalCommand("gh pr merge 9 && calc.exe"),
    ).toBe(false);
  });

  test("authorizes loopback freely and requires Tailscale + Bearer token remotely", () => {
    const { store, cleanup } = makeTestEnv();
    const cfg = store.getConfig();

    expect(
      authorizeRemoteRequest({
        remoteIp: "127.0.0.1",
        authHeader: undefined,
        config: cfg,
      }).ok,
    ).toBe(true);

    expect(
      authorizeRemoteRequest({
        remoteIp: "100.84.12.9",
        authHeader: `Bearer ${cfg.remoteToken}`,
        config: cfg,
      }),
    ).toEqual({
      ok: false,
      status: 403,
      reason: "Acceso remoto vía Tailscale desactivado en ajustes.",
    });

    const enabled = store.updateConfig({ tailscaleEnabled: true });
    expect(
      authorizeRemoteRequest({
        remoteIp: "100.84.12.9",
        authHeader: "Bearer wrong",
        config: enabled,
      }).status,
    ).toBe(401);

    expect(
      authorizeRemoteRequest({
        remoteIp: "100.84.12.9",
        authHeader: `Bearer ${enabled.remoteToken}`,
        config: enabled,
      }).ok,
    ).toBe(true);
    cleanup();
  });
});

describe("CLI providers & stream parser", () => {
  test("builds Claude Code CLI args with alias, xhigh effort, and --resume", () => {
    const cmd = buildProviderCommand({
      provider: "claude",
      model: "opus",
      effort: "xhigh",
      prompt: "Diagnostica PR #142",
      sessionId: "ses_1234",
      readOnly: true,
    });
    expect(cmd.binary).toBe("claude");
    expect(cmd.args).toContain("--output-format");
    expect(cmd.args).toContain("stream-json");
    expect(cmd.args).toContain("opus");
    expect(cmd.args).toContain("--effort");
    expect(cmd.args).toContain("xhigh");
    expect(cmd.args).toContain("--resume");
    expect(cmd.args).toContain("ses_1234");
    expect(cmd.args).toContain("--permission-mode");
  });

  test("builds Antigravity CLI (agy) args resolving effort variant slug and plan mode", () => {
    const neonCmd = buildProviderCommand({
      provider: "agy",
      model: "gemini-4-neon",
      effort: "xhigh",
      prompt: "Revisa el diff",
      sessionId: "conv_abc",
      readOnly: true,
    });
    expect(neonCmd.binary).toBe("agy");
    expect(neonCmd.args).toContain("--model");
    expect(neonCmd.args).toContain("gemini-4-neon-xhigh");
    expect(neonCmd.args).not.toContain("--effort");
    expect(neonCmd.args).toContain("--mode");
    expect(neonCmd.args).toContain("plan");
    expect(neonCmd.args).toContain("--conversation");
    expect(neonCmd.args).toContain("conv_abc");

    const orchCmd = buildProviderCommand({
      provider: "agy",
      model: "gemini-pro-orchestrator-neon",
      effort: "high",
      prompt: "Planea el refactor",
    });
    expect(orchCmd.args).toContain("gemini-pro-orchestrator-neon");
    expect(orchCmd.args).not.toContain("--effort");
  });

  test("builds Codex CLI args with ultra reasoning effort", () => {
    const cmd = buildProviderCommand({
      provider: "codex",
      model: "gpt-6.3-astra",
      effort: "ultra",
      prompt: "Analiza la regresión",
      readOnly: true,
    });
    expect(cmd.binary).toBe("codex");
    expect(cmd.args).toContain("gpt-6.3-astra");
    expect(cmd.args).toContain("model_reasoning_effort=ultra");
    expect(cmd.args).toContain("--sandbox");
    expect(cmd.args).toContain("--skip-git-repo-check");
  });

  test("builds isolated lightweight Claude orchestrator command", () => {
    const cmd = buildProviderCommand({
      provider: "claude",
      model: "opus",
      effort: "low",
      prompt: "hola",
      orchestratorMode: true,
      systemPrompt: "Eres pepe",
    });
    expect(cmd.args).toContain("--safe-mode");
    expect(cmd.args).toContain("--tools");
    expect(cmd.args).toContain("");
    expect(cmd.args).toContain("--system-prompt");
    expect(cmd.args).toContain("Eres pepe");
  });

  test("parses and strips <spawn_thread>, <schedule>, <goal_create>, and <goal_update> directives", () => {
    const plain = parseOrchestratorDirectives("¡Hola! ¿En qué te ayudo?");
    expect(plain.replyText).toBe("¡Hola! ¿En qué te ayudo?");
    expect(plain.spawnRequests).toHaveLength(0);

    const rich = parseOrchestratorDirectives(
      [
        "Dale, reviso ese PR y agendo un follow-up.",
        '<spawn_thread>{"title":"Revisión PR #18","prompt":"Revisa el PR #18","repo":"ezeoli88/app","prNumber":18,"readOnly":true}</spawn_thread>',
        '<schedule>{"title":"Follow-up PR #18","prompt":"Verificar checks","runAt":"+30m"}</schedule>',
        '<goal_create>{"title":"CI siempre verde","successCriteria":"0 fallos","repo":"ezeoli88/app","cadenceMinutes":1440}</goal_create>',
        '<goal_update>{"id":"gl_1","status":"active","progressNote":"PR #18 en revisión"}</goal_update>',
      ].join("\n"),
    );
    expect(rich.replyText).toBe("Dale, reviso ese PR y agendo un follow-up.");
    expect(rich.spawnRequests).toHaveLength(1);
    expect(rich.scheduleRequests).toHaveLength(1);
    expect(rich.goalCreates).toHaveLength(1);
    expect(rich.goalUpdates).toEqual([
      { id: "gl_1", status: "active", progressNote: "PR #18 en revisión" },
    ]);

    expect(
      sanitizeStreamingOrchestratorText('Listo.\n<spawn_thread>{"title":"parcial'),
    ).toBe("Listo.");
  });

  test("parses Claude partial deltas and usage cost metrics", () => {
    const delta = parseStreamLine(
      "claude",
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Hola " },
        },
      }),
    );
    expect(delta).toEqual([{ type: "assistant_delta", text: "Hola " }]);

    const resultWithUsage = parseStreamLine(
      "claude",
      JSON.stringify({
        type: "result",
        result: "Hola mundo",
        total_cost_usd: 0.012,
        usage: { input_tokens: 100, cache_read_input_tokens: 400, output_tokens: 25 },
      }),
    );
    expect(resultWithUsage).toContainEqual({
      type: "usage",
      usage: { inputTokens: 500, outputTokens: 25, costUsd: 0.012 },
    });
  });

  test("parses Claude stream-json init, tool_use, tool_result, and result lines", () => {
    const initEv = parseStreamLine(
      "claude",
      JSON.stringify({ type: "system", subtype: "init", session_id: "ses_abc" }),
    );
    expect(initEv[0]).toEqual({ type: "session", sessionId: "ses_abc" });

    const toolEv = parseStreamLine(
      "claude",
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "tu_1",
              name: "Bash",
              input: { command: "gh pr checks 18" },
            },
          ],
        },
      }),
    );
    expect(toolEv[0]).toMatchObject({
      type: "tool_start",
      toolUseId: "tu_1",
      tool: "Bash",
      arg: "gh pr checks 18",
    });

    const resEv = parseStreamLine(
      "claude",
      JSON.stringify({ type: "result", result: "Todo en verde." }),
    );
    expect(resEv[0]).toEqual({
      type: "assistant_text",
      text: "Todo en verde.",
    });
  });

  test("parses Antigravity CLI (agy) stream-json init, tool step_update, and result lines", () => {
    const initEv = parseStreamLine(
      "agy",
      JSON.stringify({
        event: "init",
        conversation_id: "conv_99",
        init: { cwd: "/repo" },
      }),
    );
    expect(initEv).toEqual([{ type: "session", sessionId: "conv_99" }]);

    const toolDoneEv = parseStreamLine(
      "agy",
      JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "conv_99",
          step_index: 4,
          state: "DONE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "bun run test" },
            output: "7 pass",
          },
        },
      }),
    );
    expect(toolDoneEv).toContainEqual({
      type: "tool_start",
      toolUseId: "agy_step_4",
      tool: "run_command",
      arg: "bun run test",
    });
    expect(toolDoneEv).toContainEqual({
      type: "tool_result",
      toolUseId: "agy_step_4",
      output: "7 pass",
      isError: false,
    });

    const resultEv = parseStreamLine(
      "agy",
      JSON.stringify({
        event: "result",
        result: {
          conversation_id: "conv_99",
          status: "SUCCESS",
          response: "Listo, tests en verde.\n",
        },
      }),
    );
    expect(resultEv).toContainEqual({
      type: "assistant_text",
      text: "Listo, tests en verde.",
    });
  });
});

describe("Dynamic CLI model discovery parsers", () => {
  test("parses agy models output and groups effort variants", () => {
    const sample = [
      "gemini-4-neon-high\tGemini Neon (High)",
      "gemini-4-neon-xhigh\tGemini Neon (XHigh)",
      "gemini-4-neon-low\tGemini Neon (Low)",
      "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
      "claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)",
      "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
    ].join("\n");

    const parsed = parseAgyModelsOutput(sample);
    expect(parsed.defaultModel).toBe("gemini-4-neon");
    expect(parsed.models.map((m) => m.id)).toEqual([
      "gemini-4-neon",
      "gemini-pro-orchestrator-neon",
      "claude-opus-5-5",
    ]);
    expect(parsed.models[0].label).toBe("Gemini Neon");
    expect(parsed.models[0].supportedEfforts).toEqual(["low", "high", "xhigh"]);
    expect(parsed.models[0].effortModelIds?.xhigh).toBe("gemini-4-neon-xhigh");
    expect(parsed.models[1].supportedEfforts).toEqual([]);
  });

  test("parses codex debug models JSON filtering hidden entries and sorting by priority", () => {
    const sample = JSON.stringify({
      models: [
        {
          slug: "gpt-6.2-sol",
          display_name: "GPT-6.2-Sol",
          visibility: "list",
          priority: 3,
          default_reasoning_level: "low",
          supported_reasoning_levels: [{ effort: "high" }, { effort: "low" }, { effort: "ultra" }],
        },
        {
          slug: "gpt-reserve",
          display_name: "GPT-Reserve",
          visibility: "hide",
          priority: 2,
        },
        {
          slug: "gpt-6.3-astra",
          display_name: "GPT-6.3-Astra",
          visibility: "list",
          priority: 1,
          default_reasoning_level: "low",
          supported_reasoning_levels: [{ effort: "low" }, { effort: "xhigh" }, { effort: "ultra" }],
        },
      ],
    });

    const parsed = parseCodexModelsJson(sample);
    expect(parsed.defaultModel).toBe("gpt-6.3-astra");
    expect(parsed.models.map((m) => m.id)).toEqual(["gpt-6.3-astra", "gpt-6.2-sol"]);
    expect(parsed.models[0].supportedEfforts).toEqual(["low", "xhigh", "ultra"]);
  });

  test("parses Claude Code stream-json initialize response and local cache JSON", () => {
    const initLine = JSON.stringify({
      type: "control_response",
      response: {
        response: {
          models: [
            { value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default" },
            {
              value: "opus",
              resolvedModel: "claude-opus-5-6",
              displayName: "Opus 5.6",
              supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
            },
            {
              value: "sonnet",
              resolvedModel: "claude-sonnet-5-6",
              displayName: "Sonnet 5.6",
              supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
            },
            {
              value: "claude-opus-4-6",
              resolvedModel: "claude-opus-4-6",
              displayName: "Opus 4.6",
              overflow: true,
            },
          ],
        },
      },
    });
    const parsedInit = parseClaudeInitializeOutput(initLine);
    expect(parsedInit.defaultModel).toBe("opus");
    expect(parsedInit.models.map((m) => m.id)).toEqual(["opus", "sonnet"]);
    expect(parsedInit.models[0].label).toBe("Opus 5.6");
    expect(parsedInit.models[0].hint).toBe("claude-opus-5-6");

    const cacheJson = JSON.stringify({
      catalog: {
        config: {
          models: [
            {
              id: "claude-opus-5-6",
              name: "Opus 5.6",
              section: "main",
              runtime: { family: "opus", effort_levels: ["low", "high", "xhigh"], default_effort: "high" },
            },
            {
              id: "claude-sonnet-4-6",
              name: "Sonnet 4.6",
              section: "deprecated",
              disabled: true,
            },
          ],
        },
      },
    });
    const parsedCache = parseClaudeCatalogCacheJson(cacheJson);
    expect(parsedCache.models).toHaveLength(1);
    expect(parsedCache.models[0]).toMatchObject({
      id: "opus",
      label: "Opus 5.6",
      hint: "claude-opus-5-6",
      supportedEfforts: ["low", "high", "xhigh"],
    });
  });

  test("parses opencode models stdout", () => {
    const parsed = parseOpenCodeModelsOutput("opencode/big-pickle\ngithub-copilot/claude-opus-5.6\n");
    expect(parsed.defaultModel).toBe("opencode/big-pickle");
    expect(parsed.models[1]).toMatchObject({
      id: "github-copilot/claude-opus-5.6",
      label: "claude-opus-5.6",
      hint: "github-copilot",
    });
  });
});

describe("GitHub PR diff detector", () => {
  test("detects newly failing checks and ready-to-merge transitions", () => {
    const target = {
      id: "wt_1",
      repo: "ezeoli88/api-pagos",
      prNumber: 142,
      localPath: null,
      status: "ok" as const,
      note: "",
      lastSha: "aaa1111",
      lastCheckedAt: null,
      etag: null,
      createdAt: new Date().toISOString(),
    };

    const prev: PrSnapshot = {
      number: 142,
      title: "feat: webhooks",
      state: "OPEN",
      headRefName: "feat/webhooks",
      headSha: "aaa1111",
      reviewDecision: "",
      mergeable: "MERGEABLE",
      commentCount: 0,
      failedChecks: [],
      totalChecks: 3,
      passingChecks: 3,
    };

    const broken: PrSnapshot = {
      ...prev,
      headSha: "bbb2222",
      failedChecks: ["typecheck"],
      passingChecks: 2,
    };

    const failChanges = detectPrChanges(target, prev, broken);
    expect(failChanges.some((c) => c.kind === "ci_failed")).toBe(true);

    const ready: PrSnapshot = {
      ...prev,
      reviewDecision: "APPROVED",
    };
    const readyChanges = detectPrChanges(target, prev, ready);
    expect(readyChanges.some((c) => c.kind === "ready_to_merge")).toBe(true);
  });
});

describe("HTTP API & Orchestrator workflow", () => {
  test("starts without greeting, answers casual chat without spawning threads, and respects thread model config", async () => {
    const { app, store, cleanup } = makeTestEnv();

    // 0. Fresh store must NOT seed a hardcoded greeting message
    expect(store.listOrchestratorMessages()).toHaveLength(0);

    // 1. Update bot name, sphere finish & main model
    const cfgRes = await app.request("/api/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Charlie",
        finish: "porcelana",
        provider: "claude",
        model: "opus",
        effort: "medium",
      }),
    });
    expect(cfgRes.status).toBe(200);
    const cfgBody = (await cfgRes.json()) as {
      config: { name: string; finish: string; threadUseMainModel: boolean };
    };
    expect(cfgBody.config.name).toBe("Charlie");
    expect(cfgBody.config.finish).toBe("porcelana");
    expect(cfgBody.config.threadUseMainModel).toBe(true);

    // 2. Casual greeting must NOT spawn a thread
    const hiRes = await app.request("/api/orchestrator/messages?wait=1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hola" }),
    });
    expect(hiRes.status).toBe(201);
    const hiBody = (await hiRes.json()) as {
      replyMessage: { text: string };
      thread: unknown;
      threads: unknown[];
    };
    expect(hiBody.replyMessage.text.length).toBeGreaterThan(0);
    expect(hiBody.thread).toBeNull();
    expect(hiBody.threads).toHaveLength(0);
    expect(store.listThreads()).toHaveLength(0);

    // 3. Add a watched PR
    const watchRes = await app.request("/api/watched", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spec: "ezeoli88/agente-proactivo#18" }),
    });
    expect(watchRes.status).toBe(201);

    // 4. Actionable request spawns a thread inheriting main model/effort by default
    const msgRes = await app.request("/api/orchestrator/messages?wait=1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Revisa el PR #18" }),
    });
    expect(msgRes.status).toBe(201);
    const msgBody = (await msgRes.json()) as {
      thread: { id: string; provider: string; model: string; effort: string };
    };
    expect(msgBody.thread.id).toBeTruthy();
    expect(msgBody.thread.provider).toBe("claude");
    expect(msgBody.thread.model).toBe("opus");
    expect(msgBody.thread.effort).toBe("medium");

    await Bun.sleep(450);

    // 5. Custom thread model config overrides spawned threads without changing main agent
    await app.request("/api/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        threadUseMainModel: false,
        threadProvider: "codex",
        threadModel: "gpt-6.3-astra",
        threadEffort: "xhigh",
      }),
    });
    const customThreadRes = await app.request("/api/threads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Hilo custom" }),
    });
    expect(customThreadRes.status).toBe(201);
    const customThread = (await customThreadRes.json()) as {
      provider: string;
      model: string;
      effort: string;
    };
    expect(customThread).toMatchObject({
      provider: "codex",
      model: "gpt-6.3-astra",
      effort: "xhigh",
    });

    // 6. Reply directly inside the first thread with updated effort
    const replyRes = await app.request(
      `/api/threads/${msgBody.thread.id}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Agrega un test unitario", effort: "max" }),
      },
    );
    expect(replyRes.status).toBe(201);
    await Bun.sleep(450);

    // 7. Verify snapshot contains updated thread, chat messages, and dynamic models
    const snapRes = await app.request("/api/snapshot");
    expect(snapRes.status).toBe(200);
    const snap = (await snapRes.json()) as {
      config: { name: string };
      models: { agy: { models: unknown[] }; claude: { models: unknown[] }; codex: { models: unknown[] } };
      watched: unknown[];
      threads: Array<{ id: string; effort: string; chat: unknown[] }>;
    };
    expect(snap.config.name).toBe("Charlie");
    expect(snap.models.agy.models.length).toBeGreaterThan(0);
    expect(snap.models.claude.models.length).toBeGreaterThan(0);
    expect(snap.models.codex.models.length).toBeGreaterThan(0);
    expect(snap.watched.length).toBe(1);
    const thread = snap.threads.find((t) => t.id === msgBody.thread.id)!;
    expect(thread.effort).toBe("max");
    expect(thread.chat.length).toBeGreaterThanOrEqual(2);

    // 8. Verify /api/models/refresh endpoint
    const modelsRes = await app.request("/api/models/refresh", { method: "POST" });
    expect(modelsRes.status).toBe(200);
    const modelsBody = (await modelsRes.json()) as {
      models: { agy: { provider: string } };
      config: { model: string };
    };
    expect(modelsBody.models.agy.provider).toBe("agy");
    expect(modelsBody.config.model).toBeTruthy();

    cleanup();
  });

  test("supports persistent goals, schedules, Markdown memory, Dreaming, crash recovery, kill switch, and traces", async () => {
    const { app, store, scheduler, cleanup } = makeTestEnv();

    // Cron & relative time helpers
    const ref = new Date("2026-12-29T08:30:00");
    const nextCron = computeNextCronRun("0 9 * * *", ref);
    expect(nextCron).toBeTruthy();
    expect(new Date(nextCron!).getHours()).toBe(9);
    expect(new Date(nextCron!).getMinutes()).toBe(0);

    const plus30 = resolveRelativeOrIsoTime("+30m", ref);
    expect(plus30).toBe(new Date(ref.getTime() + 30 * 60_000).toISOString());

    // Memory update parser
    const memParsed = parseMemoryUpdates(
      'Listo\n<memory_update file="projects.md"># Proyectos\n- api-pagos usa Bun</memory_update>',
    );
    expect(memParsed).toEqual([
      { file: "projects.md", content: "# Proyectos\n- api-pagos usa Bun" },
    ]);

    // Goals CRUD & manual review
    const goalRes = await app.request("/api/goals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Mantener CI verde",
        successCriteria: "0 checks fallando",
        repo: "ezeoli88/agente-proactivo",
        cadenceMinutes: 60,
      }),
    });
    expect(goalRes.status).toBe(201);
    const goal = (await goalRes.json()) as { id: string; status: string };
    expect(goal.status).toBe("active");

    const goalRun = await app.request(`/api/goals/${goal.id}/run`, {
      method: "POST",
    });
    expect(goalRun.status).toBe(200);

    // Schedules CRUD & due tick
    const schRes = await app.request("/api/schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Chequeo rápido",
        kind: "once",
        prompt: "hola",
        runAt: "+1s",
      }),
    });
    expect(schRes.status).toBe(201);
    const sch = (await schRes.json()) as { id: string };
    const tickRes = await scheduler.tick(new Date(Date.now() + 5_000));
    expect(tickRes.schedulesRun).toBe(1);
    expect(store.getSchedule(sch.id)?.enabled).toBe(false);

    // Memory edit + Dreaming consolidation
    const badMem = await app.request("/api/memory/..%2Fsecret.md", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "nope" }),
    });
    expect(badMem.status).toBe(400);

    const saveMem = await app.request("/api/memory/AGENTS.md", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# Reglas\n- Responder siempre en español.\n" }),
    });
    expect(saveMem.status).toBe(200);

    store.addMemorySignal({
      kind: "approval",
      summary: "Usuario aprobó squash merge en PR #18",
    });
    const dreamRes = await app.request("/api/memory/dream", { method: "POST" });
    expect(dreamRes.status).toBe(200);
    const dreamBody = (await dreamRes.json()) as {
      processedSignals: number;
      updatedFiles: string[];
    };
    expect(dreamBody.processedSignals).toBe(1);
    expect(dreamBody.updatedFiles).toContain("projects.md");
    expect(store.countUnprocessedMemorySignals()).toBe(0);

    // Durable crash recovery
    const stuck = store.createThread({
      title: "Hilo colgado",
      provider: "claude",
      model: "opus",
      effort: "high",
      status: "running",
    });
    const rec = store.recoverInterruptedRuns();
    expect(rec.recoveredThreads).toBeGreaterThanOrEqual(1);
    expect(store.getThread(stuck.id)?.status).toBe("error");

    // Kill switch & resume
    const ksRes = await app.request("/api/runtime/kill-switch", { method: "POST" });
    expect(ksRes.status).toBe(200);
    expect(store.getConfig().paused).toBe(true);

    const resRes = await app.request("/api/runtime/resume", { method: "POST" });
    expect(resRes.status).toBe(200);
    expect(store.getConfig().paused).toBe(false);

    // Traces recorded
    const tracesRes = await app.request("/api/traces");
    expect(tracesRes.status).toBe(200);
    const traces = (await tracesRes.json()) as Array<{ kind: string }>;
    expect(traces.some((t) => t.kind === "dreaming")).toBe(true);
    expect(traces.some((t) => t.kind === "goal_review")).toBe(true);
    expect(traces.some((t) => t.kind === "schedule")).toBe(true);

    cleanup();
  });

  test("queues rapid double-texting messages cleanly in order and allows cancelling queued items", async () => {
    const { app, store, orchestrator, cleanup } = makeTestEnv();

    // Send 3 messages rapidly without waiting: 1st starts, 2nd & 3rd queue
    const r1 = await app.request("/api/orchestrator/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "gracias" }),
    });
    const r2 = await app.request("/api/orchestrator/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "ok" }),
    });
    const r3 = await app.request("/api/orchestrator/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "este lo cancelo" }),
    });

    const b1 = (await r1.json()) as { queued: boolean };
    const b2 = (await r2.json()) as { queued: boolean; queueId: string | null };
    const b3 = (await r3.json()) as { queued: boolean; queueId: string | null };

    expect(b1.queued).toBe(false);
    expect(b2.queued).toBe(true);
    expect(b3.queued).toBe(true);
    expect(b3.queueId).toBeTruthy();

    // Runtime state exposes queued user messages for the UI tray
    const rt = orchestrator.getRuntimeState();
    expect(rt.queuedOrchestratorMessages.map((m) => m.text)).toEqual([
      "ok",
      "este lo cancelo",
    ]);

    // Cancel the 3rd message before it runs
    const delRes = await app.request(
      `/api/runtime/queue/orchestrator/${b3.queueId}`,
      { method: "DELETE" },
    );
    expect(delRes.status).toBe(200);
    expect(
      orchestrator.getRuntimeState().queuedOrchestratorMessages.map((m) => m.text),
    ).toEqual(["ok"]);

    // Demo streaming includes several timers. Wait for both turns, even on a busy host.
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      const state = orchestrator.getRuntimeState();
      if (!state.orchestratorBusy && !state.orchestratorQueueLength) break;
      await Bun.sleep(10);
    }
    expect(orchestrator.getRuntimeState().orchestratorBusy).toBe(false);

    // Messages must appear in strict alternating order [user1, bot1, user2, bot2] — never interleaved!
    const msgs = store.listOrchestratorMessages();
    expect(msgs.map((m) => m.role)).toEqual(["user", "bot", "user", "bot"]);
    expect(msgs[0].text).toBe("gracias");
    expect(msgs[2].text).toBe("ok");

    cleanup();
  });

  test("serves /mobile install page and authenticated APK download over Tailscale", async () => {
    const { app, store, cleanup } = makeTestEnv();
    const cfg = store.updateConfig({ tailscaleEnabled: true });

    // Remote without token is rejected
    const unauthMobile = await app.request("/mobile", {
      headers: { "x-agente-remote-ip": "100.79.143.95" },
    });
    expect(unauthMobile.status).toBe(401);

    const unauthApk = await app.request("/download/agente-proactivo.apk", {
      headers: { "x-agente-remote-ip": "100.79.143.95" },
    });
    expect(unauthApk.status).toBe(401);

    // Remote with query token from QR succeeds for both /mobile and APK download
    const okMobile = await app.request(
      `/mobile?token=${encodeURIComponent(cfg.remoteToken)}`,
      { headers: { "x-agente-remote-ip": "100.79.143.95" } },
    );
    expect(okMobile.status).toBe(200);
    const html = await okMobile.text();
    expect(html).toContain("/download/agente-proactivo.apk?token=");
    expect(html).toContain("agenteproactivo://pair?url=");

    const okApk = await app.request(
      `/download/agente-proactivo.apk?token=${encodeURIComponent(cfg.remoteToken)}`,
      { headers: { "x-agente-remote-ip": "100.79.143.95" } },
    );
    expect(okApk.status).toBe(200);
    expect(okApk.headers.get("content-type")).toBe(
      "application/vnd.android.package-archive",
    );

    const snapRes = await app.request("/api/snapshot");
    const snap = (await snapRes.json()) as {
      remote: { apkAvailable: boolean; apkSizeBytes: number };
    };
    expect(snap.remote.apkAvailable).toBe(true);
    expect(snap.remote.apkSizeBytes).toBeGreaterThan(0);

    cleanup();
  });

  test("executes full agent harness actions (watch_all_repos, bare repo resolution, memory_write, mobile_setup) and emits live streams", async () => {
    const { app, store, events, memory, cleanup } = makeTestEnv();

    // 1. Parse <app_action>, alias tags, and strip partial streaming directive tails
    const parsed = parseOrchestratorDirectives(
      'Listo.\n<app_action>{"action":"watch_all_repos"}</app_action>\n<memory_write>{"file":"projects.md","content":"Usa bun"}</memory_write>',
    );
    expect(parsed.replyText).toBe("Listo.");
    expect(parsed.appActions).toHaveLength(2);
    expect(parsed.appActions[0].action).toBe("watch_all_repos");
    expect(parsed.appActions[1].action).toBe("memory_write");

    expect(
      sanitizeStreamingOrchestratorText('Hola mundo\n<app_action>{"action":"wa'),
    ).toBe("Hola mundo");
    expect(sanitizeStreamingOrchestratorText("Hola mundo <ap")).toBe("Hola mundo");

    // 2. Bare repo name auto-resolves owner via GitHubIdentityService on POST /api/watched
    const bareWatchRes = await app.request("/api/watched", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spec: "agente-proactivo#12" }),
    });
    expect(bareWatchRes.status).toBe(201);
    const bareWatch = (await bareWatchRes.json()) as {
      repo: string;
      prNumber: number | null;
    };
    expect(bareWatch.repo).toBe("ezeoli88/agente-proactivo");
    expect(bareWatch.prNumber).toBe(12);

    // 3. Collect live orchestrator.stream chunks while executing harness actions
    const streamChunks: string[] = [];
    const unsub = events.subscribe((ev) => {
      if (ev.type === "orchestrator.stream" && !ev.data.done && ev.data.text) {
        streamChunks.push(ev.data.text);
      }
    });

    // 3a. "vigila todos los repos" -> adds active non-archived repos automatically
    const watchAllRes = await app.request("/api/orchestrator/messages?wait=1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "vigila todos mis repos" }),
    });
    expect(watchAllRes.status).toBe(201);
    const watchAllBody = (await watchAllRes.json()) as {
      replyMessage: { actions?: Array<{ action: string; ok: boolean }> };
    };
    expect(watchAllBody.replyMessage.actions?.[0]).toMatchObject({
      action: "watch_all_repos",
      ok: true,
    });
    const watchedRepos = store.listWatched().map((w) => w.repo);
    expect(watchedRepos).toContain("ezeoli88/agente-proactivo");
    expect(watchedRepos).toContain("ezeoli88/app-fitness");
    expect(watchedRepos).not.toContain("ezeoli88/old-archived");
    expect(streamChunks.length).toBeGreaterThan(2);

    // 3b. "guarda en memoria ..." -> writes directly to projects.md
    const memRes = await app.request("/api/orchestrator/messages?wait=1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "guarda en memoria que mi owner es ezeoli88" }),
    });
    expect(memRes.status).toBe(201);
    const memBody = (await memRes.json()) as {
      replyMessage: { actions?: Array<{ action: string; ok: boolean }> };
    };
    expect(memBody.replyMessage.actions?.[0]).toMatchObject({
      action: "memory_write",
      ok: true,
    });
    expect(memory.readFile("projects.md").content).toContain("ezeoli88");

    // 3c. "ayúdame a descargar la app android" -> enables Tailscale & attaches inline mobileCard
    expect(store.getConfig().tailscaleEnabled).toBe(false);
    const mobRes = await app.request("/api/orchestrator/messages?wait=1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "ayúdame a descargar la app en Android" }),
    });
    expect(mobRes.status).toBe(201);
    const mobBody = (await mobRes.json()) as {
      replyMessage: {
        actions?: Array<{ action: string; ok: boolean }>;
        mobileCard?: { tailscaleEnabled: boolean; apkAvailable: boolean };
      };
    };
    expect(store.getConfig().tailscaleEnabled).toBe(true);
    expect(mobBody.replyMessage.mobileCard).toBeTruthy();
    expect(mobBody.replyMessage.mobileCard?.tailscaleEnabled).toBe(true);
    expect(mobBody.replyMessage.mobileCard?.apkAvailable).toBe(true);

    unsub();
    cleanup();
  });
});

describe("Personal connectors, ICS parser & proactive alerts", () => {
  test("parses unfolded ICS events, extracts Meet links, skips cancelled events, and detects overlaps", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "X-WR-CALNAME:Ezequiel Personal",
      "BEGIN:VEVENT",
      "UID:ev-1",
      "SUMMARY:Reunión de arquitectura",
      "DTSTART:20261230T140000Z",
      "DTEND:20261230T150000Z",
      "DESCRIPTION:Link https://meet.google.com/abc-defg-hij",
      "ATTENDEE:mailto:ana@ejemplo.com",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:ev-2",
      "SUMMARY:Turno médico",
      "DTSTART:20261230T143000Z",
      "DTEND:20261230T153000Z",
      "LOCATION:Consultorio Belgrano",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:ev-3",
      "SUMMARY:Cancelado",
      "STATUS:CANCELLED",
      "DTSTART:20261230T160000Z",
      "DTEND:20261230T170000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const events = parseIcsEvents(ics, {
      fromDate: new Date("2026-12-30T10:00:00Z"),
      daysAhead: 3,
    });
    expect(events).toHaveLength(2);
    expect(events[0].title).toBe("Reunión de arquitectura");
    expect(events[0].meetLink).toBe("https://meet.google.com/abc-defg-hij");
    expect(events[0].attendees).toEqual(["ana@ejemplo.com"]);
    expect(events[0].calendarName).toBe("Ezequiel Personal");

    const conflicts = detectCalendarConflicts(events);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].eventA).toBe("Reunión de arquitectura");
    expect(conflicts[0].eventB).toBe("Turno médico");
  });

  test("detects upcoming calendar alerts and high-signal Gmail alerts with deduplication", () => {
    const now = new Date("2026-12-30T13:45:00Z");
    const events = [
      {
        id: "ev-soon",
        title: "Dentista",
        start: "2026-12-30T14:00:00Z",
        end: "2026-12-30T14:45:00Z",
        allDay: false,
        location: "Av. Santa Fe",
        attendees: [],
        meetLink: null,
        calendarName: null,
      },
      {
        id: "ev-far",
        title: "Cena",
        start: "2026-12-30T23:00:00Z",
        end: "2026-12-31T01:00:00Z",
        allDay: false,
        location: null,
        attendees: [],
        meetLink: null,
        calendarName: null,
      },
    ];
    const seen = new Set<string>();
    const firstCal = detectCalendarAlerts(events, [], seen, now);
    expect(firstCal).toHaveLength(1);
    expect(firstCal[0].title).toBe("Dentista");
    for (const a of firstCal) seen.add(a.dedupKey);
    expect(detectCalendarAlerts(events, [], seen, now)).toHaveLength(0);

    const mails = [
      {
        id: "m1",
        threadId: "t1",
        from: "Banco <alertas@banco.example>",
        subject: "Vencimiento tarjeta",
        snippet: "Tu resumen vence el 5/1.",
        date: now.toISOString(),
        unread: true,
        important: true,
        needsReply: false,
      },
      {
        id: "m2",
        threadId: "t2",
        from: "Promo <news@shop.example>",
        subject: "50% off",
        snippet: "Oferta semanal",
        date: now.toISOString(),
        unread: true,
        important: false,
        needsReply: false,
      },
    ];
    const firstMail = detectGmailAlerts(mails, seen);
    expect(firstMail).toHaveLength(1);
    expect(firstMail[0].message.id).toBe("m1");
    for (const a of firstMail) seen.add(a.dedupKey);
    expect(detectGmailAlerts(mails, seen)).toHaveLength(0);

    // Ensure headless CLI permission denials are surfaced as explicit errors
    expect(
      checkCliEnvelopeErrors(
        JSON.stringify({
          status: "SUCCESS",
          response: "",
          denied_actions: [{ action: "command", display_name: "Bash" }],
        }),
      ),
    ).toContain("Permiso denegado");
    expect(
      checkCliEnvelopeErrors(
        JSON.stringify({
          permission_denials: [{ tool_name: "mcp__claude_ai_Gmail__search_threads" }],
        }),
      ),
    ).toContain("Permiso MCP denegado");
    expect(
      checkCliEnvelopeErrors(JSON.stringify({ status: "SUCCESS", response: "{}" })),
    ).toBeNull();
  });
});

describe("MCP Bridge client & governance", () => {
  test("classifies read-only vs mutating MCP tools conservatively and parses agy mcp list", () => {
    expect(inferToolReadOnly("get_watch_summary")).toBe(true);
    expect(inferToolReadOnly("list_events")).toBe(true);
    expect(inferToolReadOnly("sequentialthinking")).toBe(true);
    expect(inferToolReadOnly("chrome_status")).toBe(true);
    expect(inferToolReadOnly("chrome_list_tabs")).toBe(true);
    expect(inferToolReadOnly("chrome_fetch_pages")).toBe(true);
    expect(inferToolReadOnly("chrome_read_feed")).toBe(true);
    expect(inferToolReadOnly("chrome_get_page_text")).toBe(true);
    expect(inferToolReadOnly("chrome_open_tab")).toBe(true);
    expect(inferToolReadOnly("chrome_close_managed_tabs")).toBe(true);
    expect(inferToolReadOnly("gemini_search_docs")).toBe(true);
    expect(inferToolReadOnly("chrome_click")).toBe(false);
    expect(inferToolReadOnly("chrome_type")).toBe(false);
    expect(inferToolReadOnly("chrome_evaluate")).toBe(false);
    expect(inferToolReadOnly("chrome_close_tab")).toBe(false);
    expect(inferToolReadOnly("chrome_batch")).toBe(false);
    expect(inferToolReadOnly("log_meal")).toBe(false);
    expect(inferToolReadOnly("delete_vaccine")).toBe(false);
    expect(inferToolReadOnly("custom_op", { readOnlyHint: true })).toBe(true);
    expect(inferToolReadOnly("get_something", { readOnlyHint: false })).toBe(
      false,
    );

    const parsedPlugins = parseAgyPluginListOutput(
      [
        "Installed plugins:",
        "- agy-chrome (enabled, 2.0.0)",
        "    Components: 1 skill, 1 rule, 1 MCP server",
        "- disabled-plugin (disabled, 1.0.0)",
        "    Components: 1 MCP server",
        "- gmail (enabled, 0.0.10)",
        "    Components: 1 skill",
        "- gemini-api (enabled, 2.16.0)",
        "    Components: 6 skills, 1 MCP server",
      ].join("\n"),
    );
    expect(parsedPlugins).toEqual(["agy-chrome", "gemini-api"]);

    const parsed = parseAgyMcpListOutput(
      [
        "NAME                 TYPE   STATUS   COMMAND/URL",
        "rutina               http   enabled  https://rutina.ezeo-cloud.workers.dev/mcp",
        "disabled-srv         http   disabled https://example.com/disabled",
        "sequential-thinking  stdio  enabled  npx -y @modelcontextprotocol/server-sequential-thinking",
      ].join("\n"),
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      name: "rutina",
      transport: "http",
      url: "https://rutina.ezeo-cloud.workers.dev/mcp",
    });
    expect(parsed[1]).toMatchObject({
      name: "sequential-thinking",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
    });

    // agy command includes read-only MCP allow rules via --settings
    const agyCmd = buildProviderCommand({
      provider: "agy",
      model: "Gemini Neon",
      effort: "high",
      prompt: "hola",
      readOnly: true,
      agyMcpAllowRules: ["mcp(docs-langchain/search_docs_by_lang_chain)"],
    });
    const settingsIdx = agyCmd.args.indexOf("--settings");
    expect(settingsIdx).toBeGreaterThan(-1);
    expect(JSON.parse(agyCmd.args[settingsIdx + 1])).toEqual({
      permissions: { allow: ["mcp(docs-langchain/search_docs_by_lang_chain)"] },
    });
  });

  test("locks Gmail & Google Calendar strictly to agy_plugin and syncs agy MCPs via /api/mcp/sync-agy", async () => {
    const { app, store, cleanup } = makeTestEnv();
    try {
      const connectors = store.listConnectors();
      expect(connectors.map((c) => c.transport)).toEqual([
        "agy_plugin",
        "agy_plugin",
      ]);

      const syncRes = await app.request("/api/mcp/sync-agy", { method: "POST" });
      expect(syncRes.status).toBe(200);
      const body = (await syncRes.json()) as {
        servers: Array<{ name: string; transport: string; url: string | null }>;
      };
      expect(body.servers.some((s) => s.name === "rutina")).toBe(true);

      const contPrompt = buildMcpContinuationPrompt({
        userText: "precio de la play 5",
        outputs: [
          {
            server: "agy-chrome_agy-chrome",
            tool: "chrome_get_page_text",
            ok: true,
            text: "PlayStation 5 Slim 1TB $1.299.999",
          },
        ],
        round: 1,
        maxRounds: 4,
        includeUserContext: true,
      });
      expect(contPrompt).toContain("Pedido original del usuario");
      expect(contPrompt).toContain("PlayStation 5 Slim");
      expect(contPrompt).toContain("NUNCA pegues JSON crudo");

      const finalRoundPrompt = buildMcpContinuationPrompt({
        userText: "precio de la play 5",
        outputs: [
          {
            server: "agy-chrome_agy-chrome",
            tool: "chrome_close_managed_tabs",
            ok: true,
            text: '{"closed":1}',
          },
        ],
        round: 4,
        maxRounds: 4,
      });
      expect(finalRoundPrompt).toContain("NO emitas más");
    } finally {
      cleanup();
    }
  });

  test("connects to a real Streamable HTTP MCP server, discovers tools, runs read-only calls directly, and gates writes behind approval", async () => {
    const callsMade: Array<{ name: string; args: Record<string, unknown> }> = [];
    const mockMcp = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as {
          id?: number;
          method: string;
          params?: Record<string, unknown>;
        };
        if (body.method === "initialize") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                protocolVersion: "2025-03-26",
                capabilities: { tools: {} },
                serverInfo: { name: "mock-rutina", version: "1.0.0" },
              },
            }),
            {
              headers: {
                "Content-Type": "application/json",
                "Mcp-Session-Id": "sess_mock_1",
              },
            },
          );
        }
        if (body.method === "notifications/initialized") {
          return new Response(null, { status: 204 });
        }
        if (body.method === "tools/list") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: [
                {
                  name: "get_watch_summary",
                  description: "Resumen diario de sueño y pasos",
                  annotations: { readOnlyHint: true },
                },
                {
                  name: "log_meal",
                  description: "Registrar una comida",
                  annotations: { readOnlyHint: false },
                },
              ],
            },
          });
        }
        if (body.method === "tools/call") {
          const toolName = String(body.params?.name ?? "");
          const toolArgs = (body.params?.arguments ?? {}) as Record<
            string,
            unknown
          >;
          callsMade.push({ name: toolName, args: toolArgs });
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [
                {
                  type: "text",
                  text:
                    toolName === "get_watch_summary"
                      ? "Sueño: 7h 40m · Pasos: 8.420"
                      : `Comida registrada: ${String(toolArgs.meal ?? "ok")}`,
                },
              ],
            },
          });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
      },
    });

    const { app, store, orchestrator, cleanup } = makeTestEnv();
    try {
      // 1. Register and refresh MCP server via HTTP API
      const createRes = await app.request("/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "rutina",
          transport: "http",
          url: `http://127.0.0.1:${mockMcp.port}/mcp`,
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { id: string };

      const refreshRes = await app.request(`/api/mcp/${created.id}/refresh`, {
        method: "POST",
      });
      expect(refreshRes.status).toBe(200);
      const refreshed = (await refreshRes.json()) as {
        status: string;
        tools: Array<{ name: string; readOnlyHint: boolean }>;
      };
      expect(refreshed.status).toBe("ok");
      expect(refreshed.tools).toHaveLength(2);
      expect(
        refreshed.tools.find((t) => t.name === "get_watch_summary")
          ?.readOnlyHint,
      ).toBe(true);
      expect(
        refreshed.tools.find((t) => t.name === "log_meal")?.readOnlyHint,
      ).toBe(false);

      // 2. Direct read-only call via HTTP API succeeds
      const readCall = await app.request(`/api/mcp/${created.id}/call`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tool: "get_watch_summary", args: {} }),
      });
      expect(readCall.status).toBe(200);
      const readBody = (await readCall.json()) as { ok: boolean; text: string };
      expect(readBody.ok).toBe(true);
      expect(readBody.text).toContain("7h 40m");

      // 3. Mutating MCP tool via PendingAction waits for explicit approval
      const pending = store.createPendingAction({
        kind: "mcp_call",
        title: "MCP · rutina.log_meal",
        summary: "Registrar almuerzo",
        payload: {
          serverId: created.id,
          server: "rutina",
          tool: "log_meal",
          args: { meal: "milanesa con ensalada" },
        },
      });
      expect(callsMade.filter((c) => c.name === "log_meal")).toHaveLength(0);

      const approved = await orchestrator.approvePendingAction(pending.id);
      expect(approved.status).toBe("executed");
      expect(approved.resultText).toContain("milanesa con ensalada");
      expect(callsMade.filter((c) => c.name === "log_meal")).toHaveLength(1);
    } finally {
      mockMcp.stop(true);
      cleanup();
    }
  });
});

describe("Personal Inbox, Life Domains, Personal Memory, Briefing & Approvals", () => {
  test("manages Inbox tasks, domain goals, personal memory, daily briefing, and approval-gated Gmail send", async () => {
    const { app, store, memory, scheduler, events, cleanup } = makeTestEnv();

    // 1. Personal memory files personal.md & routines.md are seeded
    const memFiles = memory.listFiles().map((f) => f.name);
    expect(memFiles).toContain("personal.md");
    expect(memFiles).toContain("routines.md");

    const putPersonal = await app.request("/api/memory/personal.md", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "# Vida personal\n- Cumpleaños de mamá: 14 de julio.\n",
      }),
    });
    expect(putPersonal.status).toBe(200);
    expect(memory.buildPromptContext()).toContain("14 de julio");

    // 2. System schedules include sys_briefing at 08:30
    scheduler.ensureDefaultSchedules();
    const briefingSch = store.getSchedule("sys_briefing");
    expect(briefingSch).toBeTruthy();
    expect(briefingSch?.action).toBe("daily_briefing");
    expect(briefingSch?.cronExpr).toBe("30 8 * * *");

    // 3. Domain-tagged goals (personal/salud vs dev)
    const goalRes = await app.request("/api/goals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Entrenar 4 veces por semana",
        domain: "salud",
        successCriteria: "4 sesiones registradas cada semana",
      }),
    });
    expect(goalRes.status).toBe(201);
    const saludGoal = (await goalRes.json()) as { id: string; domain: string };
    expect(saludGoal.domain).toBe("salud");

    // 4. Personal Inbox CRUD + chat <app_action> task_add
    const taskRes = await app.request("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Pagar expensas",
        domain: "finanzas",
        priority: "high",
        dueAt: "+2h",
      }),
    });
    expect(taskRes.status).toBe(201);
    const createdTask = (await taskRes.json()) as {
      id: string;
      domain: string;
      priority: string;
      status: string;
      dueAt: string | null;
    };
    expect(createdTask.domain).toBe("finanzas");
    expect(createdTask.priority).toBe("high");
    expect(createdTask.dueAt).toBeTruthy();

    const chatTaskRes = await app.request("/api/orchestrator/messages?wait=1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "anotame sacar turno dentista" }),
    });
    expect(chatTaskRes.status).toBe(201);
    expect(
      store.listTasks().some((t) => t.title.includes("sacar turno dentista")),
    ).toBe(true);

    const completeRes = await app.request(`/api/tasks/${createdTask.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "done" }),
    });
    expect(completeRes.status).toBe(200);
    expect(store.getTask(createdTask.id)?.status).toBe("done");

    // 5. Daily briefing syncs demo connectors & posts notification + briefing message
    const notifications: Array<{ title: string; body: string }> = [];
    const unsub = events.subscribe((ev) => {
      if (ev.type === "notification") notifications.push(ev.data);
    });
    const briefRes = await app.request("/api/connectors/briefing", {
      method: "POST",
    });
    expect(briefRes.status).toBe(200);
    const snapAfterBrief = store.getPersonalContextSnapshot();
    expect(snapAfterBrief.calendar.events.length).toBeGreaterThan(0);
    expect(snapAfterBrief.gmail.messages.length).toBeGreaterThan(0);
    expect(
      notifications.some((n) => n.title.includes("Briefing matutino")),
    ).toBe(true);

    // 6. External write (gmail_send) via chat creates DecisionCard + PendingAction,
    //    executes on approve and records feedback.md
    const mailReq = await app.request("/api/orchestrator/messages?wait=1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "quiero enviar mail de confirmación" }),
    });
    expect(mailReq.status).toBe(201);
    const mailBody = (await mailReq.json()) as {
      replyMessage: {
        id: string;
        decisionCard?: {
          actionType: string;
          chosen: boolean;
          payload?: { actionId?: string };
        };
      };
    };
    expect(mailBody.replyMessage.decisionCard?.actionType).toBe(
      "approve_action",
    );
    const actionId = mailBody.replyMessage.decisionCard?.payload?.actionId!;
    expect(store.getPendingAction(actionId)?.status).toBe("pending");

    // Approve via DecisionCard endpoint
    const approveRes = await app.request(
      `/api/orchestrator/decisions/${mailBody.replyMessage.id}`,
      { method: "POST" },
    );
    expect(approveRes.status).toBe(200);
    expect(store.getPendingAction(actionId)?.status).toBe("executed");
    expect(memory.readFile("feedback.md").content).toContain("APROBADO");

    // 7. Rejecting a pending action marks rejected without executing
    const mailReq2 = await app.request("/api/orchestrator/messages?wait=1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "manda un mail de prueba" }),
    });
    const mailBody2 = (await mailReq2.json()) as {
      replyMessage: {
        id: string;
        decisionCard?: { payload?: { actionId?: string } };
      };
    };
    const actionId2 = mailBody2.replyMessage.decisionCard?.payload?.actionId!;
    const rejectRes = await app.request(
      `/api/orchestrator/decisions/${mailBody2.replyMessage.id}/reject`,
      { method: "POST" },
    );
    expect(rejectRes.status).toBe(200);
    expect(store.getPendingAction(actionId2)?.status).toBe("rejected");
    expect(memory.readFile("feedback.md").content).toContain("RECHAZADO");

    unsub();
    cleanup();
  });

  test("persists notifications for schedules and due Inbox tasks, deduplicates reminders, and replays backlog over SSE", async () => {
    const { app, store, scheduler, cleanup } = makeTestEnv();

    // 1. Create a one-shot schedule and run it -> emits & persists a "schedule" notification
    const sch = store.createSchedule({
      title: "Tomar vitaminas",
      kind: "once",
      action: "orchestrator_prompt",
      prompt: "Recuérdame tomar vitaminas",
      nextRunAt: new Date(Date.now() - 10_000).toISOString(),
      enabled: true,
      createdBy: "agent",
    });

    // 2. Create a due Inbox task -> tick reminds once without repeating
    const dueTask = store.createTask({
      title: "Pagar internet",
      domain: "finanzas",
      priority: "high",
      dueAt: new Date(Date.now() - 5_000).toISOString(),
      source: "agent",
    });

    const tick1 = await scheduler.tick(new Date());
    expect(tick1.schedulesRun).toBe(1);
    expect(tick1.tasksReminded).toBe(1);

    // Second tick does NOT re-remind the same task or schedule
    const tick2 = await scheduler.tick(new Date());
    expect(tick2.schedulesRun).toBe(0);
    expect(tick2.tasksReminded).toBe(0);

    // 3. GET /api/notifications?since=0 returns both persisted notifications in order
    const listRes = await app.request("/api/notifications?since=0");
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      latestId: number;
      notifications: Array<{ id: number; title: string; body: string; kind: string }>;
    };
    expect(listBody.latestId).toBeGreaterThanOrEqual(2);
    expect(listBody.notifications.some((n) => n.kind === "task_due" && n.body.includes("Pagar internet"))).toBe(true);
    expect(listBody.notifications.some((n) => n.kind === "schedule" && n.title.includes(sch.title))).toBe(true);

    // 4. GET /api/notifications/stream?since=0 replays backlog over SSE
    const ctrl = new AbortController();
    const sseRes = await app.request("/api/notifications/stream?since=0", {
      signal: ctrl.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const reader = sseRes.body!.getReader();
    const firstChunk = new TextDecoder().decode((await reader.read()).value ?? new Uint8Array());
    const secondChunk = new TextDecoder().decode((await reader.read()).value ?? new Uint8Array());
    ctrl.abort();
    reader.releaseLock();
    const combined = firstChunk + secondChunk;
    expect(combined).toContain("event: ready");
    expect(combined).toContain("event: notification");

    // 5. Rescheduling task dueAt resets reminder so it can fire again
    store.updateTask(dueTask.id, {
      dueAt: new Date(Date.now() - 1_000).toISOString(),
    });
    const tick3 = await scheduler.tick(new Date());
    expect(tick3.tasksReminded).toBe(1);

    cleanup();
  });

  test("parses <ui_card> & <ui_widget>, sanitizes streaming & unsafe URLs, persists cards in SQLite, and brands Gmail approvals", () => {
    const { store, cleanup } = makeTestEnv();
    try {
      const raw = [
        "Encontré estas opciones para la PlayStation 5:",
        '<ui_card>{"type":"search","title":"PlayStation 5 · Mercado Libre","source":"Mercado Libre","items":[{"title":"Sony PS5 Slim 1TB","price":"$ 1.299.999","badge":"Mejor precio","url":"https://mercadolibre.com.ar/ps5"},{"title":"Link inseguro","url":"javascript:alert(1)"}]}</ui_card>',
        '<ui_card>{"type":"gmail","status":"draft","to":"ana@ejemplo.com","subject":"Propuesta","body":"Te paso los detalles."}</ui_card>',
        '<ui_card>{"type":"calendar","status":"upcoming","title":"Turno flebólogo","start":"2027-01-05T11:00:00-03:00","end":"2027-01-05T12:00:00-03:00","location":"Castelar"}</ui_card>',
        '<ui_widget title="Calculadora de cuotas" height="240"><div><b>12 cuotas</b></div></ui_widget>',
      ].join("\n");

      const parsed = parseOrchestratorDirectives(raw);
      expect(parsed.replyText).toBe("Encontré estas opciones para la PlayStation 5:");
      expect(parsed.uiCards).toHaveLength(4);
      expect(parsed.uiCards[0].type).toBe("search");
      if (parsed.uiCards[0].type === "search") {
        expect(parsed.uiCards[0].items[0].url).toBe("https://mercadolibre.com.ar/ps5");
        expect(parsed.uiCards[0].items[1].url).toBeUndefined();
      }
      expect(parsed.uiCards[1]).toMatchObject({
        type: "gmail",
        status: "draft",
        to: "ana@ejemplo.com",
      });
      expect(parsed.uiCards[2]).toMatchObject({
        type: "calendar",
        title: "Turno flebólogo",
      });
      expect(parsed.uiCards[3]).toMatchObject({
        type: "widget",
        title: "Calculadora de cuotas",
        height: 240,
      });

      // Streaming sanitizer hides partial <ui_card and <ui_widget tags cleanly
      expect(
        sanitizeStreamingOrchestratorText('Aquí va:\n<ui_card>{"type":"search"'),
      ).toBe("Aquí va:");
      expect(
        sanitizeStreamingOrchestratorText('Mirá:\n<ui_widget title="Grafico"><div>'),
      ).toBe("Mirá:");

      // Persists and reloads cards from SQLite
      const saved = store.addOrchestratorMessage({
        role: "bot",
        text: parsed.replyText,
        cards: parsed.uiCards,
      });
      const reloaded = store.listOrchestratorMessages().find((m) => m.id === saved.id);
      expect(reloaded?.cards).toHaveLength(4);
      expect(reloaded?.cards?.[3]).toMatchObject({
        type: "widget",
        title: "Calculadora de cuotas",
      });
    } finally {
      cleanup();
    }
  });

  test("personalizes Gmail triage with user memory, learns from Ignorar/Inbox feedback, and updates connector sync interval", async () => {
    const { app, store, memory, orchestrator, cleanup } = makeTestEnv();
    try {
      memory.writeFile(
        "personal.md",
        "# Personal\n- Buscando puestos de AI Engineer remoto.\n",
      );
      store.createGoal({
        title: "Cerrar entrevistas de AI Engineer",
        domain: "dev",
      });

      const triageCtx = orchestrator.buildPersonalTriageContext();
      expect(triageCtx).toContain("AI Engineer remoto");
      expect(triageCtx).toContain("Cerrar entrevistas de AI Engineer");

      const prompt = buildGmailTriagePrompt("is:unread", triageCtx);
      expect(prompt).toContain("Perfil, memoria, objetivos y feedback");
      expect(prompt).toContain("GMAIL IGNORADO");
      expect(prompt).toContain('"reason":null');

      // 1. Trigger a personalized Gmail alert and dismiss ("Ignorar") -> recorded in feedback.md
      await orchestrator.handleGmailAlert({
        dedupKey: "gmail:m_promo",
        summary: "Correo destacado",
        message: {
          id: "m_promo",
          threadId: "t_promo",
          from: "LinkedIn <alerts@linkedin.com>",
          subject: "Ofertas semanales",
          snippet: "Resumen genérico",
          date: new Date().toISOString(),
          unread: true,
          important: true,
          needsReply: false,
          reason: "Alerta laboral de LinkedIn",
        },
      });
      const msgs1 = store.listOrchestratorMessages();
      const alertMsg1 = msgs1[msgs1.length - 1];
      expect(alertMsg1.decisionCard?.brand).toBe("gmail");
      expect(alertMsg1.decisionCard?.payload?.reason).toBe(
        "Alerta laboral de LinkedIn",
      );
      await orchestrator.rejectDecision(alertMsg1.id);
      expect(memory.readFile("feedback.md").content).toContain(
        "GMAIL IGNORADO: LinkedIn <alerts@linkedin.com>",
      );

      // 2. Accept a useful Gmail alert ("Agregar al Inbox") -> resolves in-place & logs GMAIL ÚTIL
      await orchestrator.handleGmailAlert({
        dedupKey: "gmail:m_useful",
        summary: "Correo que espera respuesta",
        message: {
          id: "m_useful",
          threadId: "t_useful",
          from: "Recruiter <recruiter@startup.ai>",
          subject: "Entrevista técnica AI Engineer",
          snippet: "¿Podés el jueves a las 15hs?",
          date: new Date().toISOString(),
          unread: true,
          important: true,
          needsReply: true,
          reason: "Entrevista alineada con tu búsqueda de AI Engineer",
        },
      });
      const msgs2 = store.listOrchestratorMessages();
      const alertMsg2 = msgs2[msgs2.length - 1];
      await orchestrator.handleDecision(alertMsg2.id);
      const updatedAlert2 = store
        .listOrchestratorMessages()
        .find((m) => m.id === alertMsg2.id);
      expect(updatedAlert2?.decisionCard?.resultStatus).toBe("ok");
      expect(memory.readFile("feedback.md").content).toContain(
        "GMAIL ÚTIL: Recruiter <recruiter@startup.ai>",
      );

      // 3. Connector syncIntervalMs is configurable via PATCH /api/connectors/gmail
      const patchRes = await app.request("/api/connectors/gmail", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ syncIntervalMs: 900_000 }),
      });
      expect(patchRes.status).toBe(200);
      expect(store.getConnector("gmail")?.syncIntervalMs).toBe(900_000);
    } finally {
      cleanup();
    }
  });
});

describe("Plan diario y rendimiento", () => {
  test("las preferencias sobreviven al siguiente pedido y la API rechaza datos inválidos", async () => {
    const { app, store, cleanup } = makeTestEnv();
    try {
      store.createTask({ title: "Revisar pedidos", priority: "high" });
      const send = (path: string, payload: unknown, origin = "http://tauri.localhost") =>
        app.request(path, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify(payload),
        });
      const day = "/api/planning/day?offset=1";
      const plan = (await (await app.request(day)).json()) as {
        date: string;
        settings: Record<string, unknown>;
      };
      expect(
        (await send(day, { day: plan.date, settings: { ...plan.settings, taskMinutes: 65 } }))
          .status,
      ).toBe(200);
      expect(await (await app.request(day)).json()).toMatchObject({
        settings: { taskMinutes: 65 },
      });
      expect(
        (await send(day, { day: plan.date, settings: { ...plan.settings, start: "25:30" } }))
          .status,
      ).toBe(400);
      expect((await app.request("/api/performance?days=31")).status).toBe(400);
      const prefs = { adaptive: true, savedMinutesPerMission: 20 };
      expect((await send("/api/performance", prefs, "https://example.org")).status).toBe(403);
      expect((await send("/api/performance", prefs)).status).toBe(200);
      expect(await (await app.request("/api/performance?days=1")).json()).toMatchObject({
        settings: prefs,
        days: 1,
      });
      expect((await send("/api/missions/sequence", { repositories: [] })).status).toBe(400);
      expect((await send("/api/missions/sequence", {}, "https://example.org")).status).toBe(403);
    } finally {
      cleanup();
    }
  });
});
describe("Proactividad", () => {
  const rule = {
    name: "Revisar factura",
    trigger: "gmail.received",
    contains: "factura",
    action: "task",
    template: "Pagar {titulo}",
    cooldownMinutes: 15,
    delayHours: 2,
  } as const;
  const now = new Date("2026-12-20T18:00:00Z");
  const plus = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
  const post = (body: unknown) => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  test("una misión nacida en Gmail conserva el evento, respeta el filtro y solo admite remitentes exactos para iniciar", async () => {
    const { app, orchestrator, cleanup } = makeTestEnv();
    try {
      const spec = {
        ...rule,
        action: "mission",
        enabled: true,
        mission: { autoStart: false, criteria: "Describir la factura" },
      };
      const invalid = { ...spec, mission: { ...spec.mission, autoStart: true } };
      expect((await app.request("/api/proactivity/rules", post(invalid))).status).toBe(400);
      expect(
        (
          await app.request("/api/proactivity/rules", {
            ...post(spec),
            headers: { "Content-Type": "application/json", Origin: "https://otro.example" },
          })
        ).status,
      ).toBe(403);
      expect((await app.request("/api/proactivity/rules", post(spec))).status).toBe(200);
      const event = {
        trigger: "gmail.received" as const,
        key: "email-1",
        title: "Factura",
        detail: "Resumen mensual",
      };
      const engine = orchestrator.proactivity;
      engine.dispatch({ ...event, title: "Calendario" });
      expect(orchestrator.missions.list()).toHaveLength(0);
      engine.dispatch(event);
      engine.dispatch(event);
      const ms = orchestrator.missions.list();
      expect(ms).toHaveLength(1);
      expect(ms[0]).toMatchObject({ status: "draft", watchId: null, title: "Pagar Factura" });
      expect(ms[0].origin?.context).toContain("Resumen mensual");
      expect(() => orchestrator.missions.control(ms[0].id, "start", { watchId: "otra" })).toThrow();
      expect((await app.request(`/api/missions/${ms[0].id}/solutions`)).status).toBe(200);
    } finally {
      cleanup();
    }
  });
  test("vigila comentarios y CI con ETag estable sin duplicar trabajo aunque la lectura de líneas falle", async () => {
    const { store, orchestrator, cleanup } = makeTestEnv();
    try {
      const watch = store.addWatched({
        repo: "tienda/pr",
        localPath: "clon-de-demostracion",
        prNumber: 9,
      });
      orchestrator.proactivity.saveRule(
        {
          ...rule,
          trigger: "github.review_feedback",
          exactMatch: "repo",
          contains: watch.repo,
          action: "mission",
          mission: { watchId: watch.id, criteria: "Revisar", autoStart: false },
        },
        true,
      );
      let check = "SUCCESS",
        fail = false,
        content = "Informe";
      const events: string[] = [];
      const poller = new GitHubPoller(
        store,
        (change) => {
          events.push(change.kind);
        },
        () => {},
        async (bin, args) => {
          expect(bin).toBe("gh");
          const response = (stdout: string, exitCode = 0) => ({
            exitCode,
            stdout,
            stderr: "",
            timedOut: false,
            durationMs: 1,
          });
          if (args.includes("-i")) return response("HTTP/2 304 Not Modified\nETag: stable\n\n");
          if (args[0] === "pr")
            return response(
              JSON.stringify({
                number: 9,
                state: "OPEN",
                headRefOid: "a".repeat(40),
                headRefName: "feat/cart",
                baseRefName: "main",
                isCrossRepository: false,
                statusCheckRollup: [{ name: "test", conclusion: check }],
              }),
            );
          return response(
            JSON.stringify([
              { id: 45, body: content, author_association: "MEMBER", path: "app.ts", line: 3 },
            ]),
            fail ? 1 : 0,
          );
        },
      );
      await poller.scanAll();
      expect(events).toEqual([]);
      check = "FAILURE";
      fail = true;
      content = "Corregí el redondeo";
      await poller.scanAll();
      fail = false;
      await poller.scanAll();
      await poller.scanAll();
      expect(events).toEqual(["ci_failed", "new_comments"]);
    } finally {
      cleanup();
    }
  });
  test("detecta comentarios de línea editados, separa PR y exige revisión humana para remitentes externos", async () => {
    const { store, orchestrator, cleanup } = makeTestEnv();
    try {
      const watch = store.addWatched({
        repo: "ejemplo/tienda",
        localPath: "clon-de-demostracion",
        prNumber: 17,
      });
      const item = {
        id: 10,
        body: "Corregir el cálculo",
        author_association: "NONE",
        user: { login: "lector" },
        path: "pago.ts",
        line: 40,
      };
      const snapshot: PrSnapshot = {
        number: 17,
        title: "Pago",
        state: "OPEN",
        headRefName: "feat/pago",
        headSha: "a".repeat(40),
        baseRefName: "main",
        sameRepository: true,
        reviewDecision: "",
        mergeable: "",
        commentCount: 1,
        failedChecks: [],
        totalChecks: 1,
        passingChecks: 1,
        feedback: reviewNotes([item]),
      };
      const prev = { ...snapshot, feedback: reviewNotes([{ ...item, body: "Primero" }]) };
      expect(detectPrChanges(watch, snapshot, snapshot)).toEqual([]);
      expect(detectPrChanges(watch, { ...prev, number: 16 }, snapshot)).toEqual([]);
      const changes = detectPrChanges(watch, prev, snapshot);
      expect(changes[0].feedback?.[0].text).toContain("pago.ts:40");
      expect(reviewNotes([{ ...item, user: { login: "test[bot]" } }])).toHaveLength(0);
      expect(reviewNotes([{ ...item, author_association: "MEMBER" }])[0].trusted).toBe(true);
      const engine = orchestrator.proactivity;
      const r = {
        ...rule,
        action: "mission" as const,
        trigger: "github.review_feedback" as const,
        exactMatch: "repo" as const,
        contains: watch.repo,
        template: "Revisar {titulo}",
        mission: { criteria: "Corregir pago", autoStart: true, watchId: watch.id, repairLimit: 1 },
      };
      expect(() =>
        engine.saveRule({ ...r, mission: { ...r.mission, repairLimit: 10 } }, true),
      ).toThrow();
      expect(() => engine.saveRule({ ...r, contains: "otro/repo" }, true)).toThrow();
      engine.saveRule(r, true);
      await orchestrator.handleGitHubChange(changes[0]);
      const ms = orchestrator.missions.list();
      expect(ms).toHaveLength(1);
      expect(ms[0].origin?.pr).toMatchObject({ number: 17, sha: snapshot.headSha });
      expect(ms[0].origin?.context).toContain("pago.ts:40");
      expect(ms[0].status).toBe("draft");
      expect(ms[0].reason).toContain("origen");
      expect(store.listThreads()).toHaveLength(0);
    } finally {
      cleanup();
    }
  });
  test("simula sin escribir, permite editar, pausar y eliminar y rechaza acciones externas o recursivas", async () => {
    const { app, store, orchestrator, cleanup } = makeTestEnv();
    try {
      const engine = orchestrator.proactivity;
      const preview = await app.request(
        "/api/proactivity/rules/simulate",
        post({ rule, title: "FACTÚRA 3" }),
      );
      expect(await preview.json()).toEqual({
        matches: true,
        action: "task",
        text: "Pagar FACTÚRA 3",
      });
      expect(engine.snapshot().runs).toHaveLength(0);
      expect(store.listTasks()).toHaveLength(0);
      for (const invalid of [
        { action: "gmail_send" },
        { trigger: "commitment.due" },
        { trigger: "__proto__" },
        { delayHours: -3 },
      ]) {
        expect(
          (await app.request("/api/proactivity/rules", post({ ...rule, ...invalid }))).status,
        ).toBe(400);
      }
      const { id } = (await (await app.request("/api/proactivity/rules", post(rule))).json()) as {
        id: string;
      };
      const ev = { trigger: rule.trigger, key: "mail1", title: "Factura luz", detail: "detalle" };
      engine.dispatch(ev, now);
      expect(store.listTasks()).toHaveLength(0);
      await app.request("/api/proactivity/rules", post({ ...rule, id, enabled: true }));
      engine.dispatch({ ...ev, title: "Informe" }, now);
      engine.dispatch(ev, now);
      engine.dispatch(ev, plus(18));
      engine.dispatch({ ...ev, key: "mail2" }, plus(10));
      engine.dispatch({ ...ev, key: "mail3" }, plus(16));
      expect(store.listTasks().map((t) => t.title)).toEqual([
        "Pagar Factura luz",
        "Pagar Factura luz",
      ]);
      expect(store.listTasks()[0].dueAt).toBe(plus(120).toISOString());
      expect(engine.snapshot().runs.map((r) => r.status)).toEqual(["ok", "skipped", "ok"]);
      await app.request(`/api/proactivity/rules/${id}`, { method: "DELETE" });
      expect(engine.snapshot().rules).toHaveLength(0);
    } finally {
      cleanup();
    }
  });

  test("el chat genera un borrador desactivado, propone compromisos y respeta el rechazo", async () => {
    const { orchestrator, cleanup, app, store } = makeTestEnv();
    try {
      const engine = orchestrator.proactivity;
      await orchestrator.handleOrchestratorMessage("Cuando llegue una factura, agregala al Inbox");
      expect(engine.snapshot().rules[0]).toMatchObject({
        enabled: false,
        trigger: "gmail.received",
      });
      const text = "Me comprometo a enviar el informe mañana";
      await orchestrator.handleOrchestratorMessage(text);
      engine.commitments.observeChat(text);
      engine.commitments.observeChat("¿Me comprometo a comprarlo?");
      const list = engine.commitments.list();
      expect(list).toHaveLength(1);
      expect(list[0].status).toBe("suggested");
      expect(store.listTasks()).toHaveLength(0);
      await app.request(
        `/api/proactivity/commitments/${list[0].id}`,
        post({ operation: "dismiss" }),
      );
      engine.commitments.observeChat(text);
      expect(engine.commitments.list()).toHaveLength(0);
    } finally {
      cleanup();
    }
  });

  test("Gmail procesa una vez los eventos y cierra respuestas solo con evidencia posterior del mismo hilo", async () => {
    const { store, orchestrator, connectors, cleanup } = makeTestEnv();
    try {
      const engine = orchestrator.proactivity;
      engine.saveRule({ ...rule, contains: "turno" }, true);
      await connectors.syncConnector("gmail");
      await connectors.syncConnector("gmail");
      expect(store.listTasks()).toHaveLength(1);
      expect(engine.commitments.list()).toHaveLength(1);
      const card = store
        .listOrchestratorMessages()
        .find((m) => m.decisionCard?.payload?.sourceRef === "gmail:demo_mail_2")!;
      await orchestrator.handleDecision(card.id);
      const tracked = engine.commitments.list()[0];
      expect(tracked.status).toBe("open");
      expect(store.listTasks()).toHaveLength(2);
      expect(engine.commitments.trackedThreads()).toEqual(["demo_thr_2"]);
      const fact = {
        id: "m3",
        date: new Date(Date.now() + 60000).toISOString(),
        direction: "sent" as const,
        threadId: "demo_thr_2",
      };
      engine.commitments.observeMail(
        [],
        [
          { ...fact, direction: "received" },
          { ...fact, threadId: "other" },
          { ...fact, id: "demo_mail_2" },
          { ...fact, date: "2000-01-01T00:00:00Z" },
        ],
        false,
      );
      expect(store.getTask(tracked.taskId!)?.status).toBe("open");
      engine.commitments.observeMail([], [fact], false);
      expect(store.getTask(tracked.taskId!)?.status).toBe("done");
      expect(engine.commitments.list()[0].resolution).toContain("enviada");
      expect(engine.commitments.trackedThreads()).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test("Enviados es optativo y recibir un correo no prueba el cumplimiento de una promesa", () => {
    const { orchestrator, cleanup } = makeTestEnv();
    try {
      const tracker = orchestrator.proactivity.commitments;
      const fact = {
        id: "m",
        threadId: "a",
        direction: "sent",
        date: now.toISOString(),
        summary: "Enviar informe",
        commitment: "promise",
      };
      const evidence = parseMailEvidence([
        fact,
        { ...fact, id: "m2", commitment: "waiting" },
        { ...fact, date: "??" },
      ]);
      expect(evidence).toHaveLength(2);
      tracker.observeMail([], evidence, false);
      expect(tracker.list()).toHaveLength(0);
      tracker.observeMail([], evidence, true);
      for (const c of tracker.list()) tracker.update(c.id, "start");
      tracker.observeMail(
        [],
        [{ id: "m3", threadId: "a", date: plus(1).toISOString(), direction: "received" }],
        true,
      );
      expect(tracker.list().find((c) => c.kind === "waiting")?.status).toBe("done");
      expect(tracker.list().find((c) => c.kind === "promise")?.status).toBe("open");
      expect(buildGmailTriagePrompt("is:unread")).not.toContain("in:sent");
      expect(
        buildGmailTriagePrompt("is:unread", null, { threads: ["a"], scanSent: true }),
      ).toContain("in:sent");
    } finally {
      cleanup();
    }
  });

  test("las decisiones del panel caducan en el móvil y una regla nueva no importa mensajes ya vistos", async () => {
    const { connectors, orchestrator, store, cleanup } = makeTestEnv();
    try {
      const engine = orchestrator.proactivity;
      await connectors.syncConnector("gmail");
      const n = store
        .listNotificationsSince(0)
        .notifications.find((n) => n.body.includes("entrega"))!;
      const suggestion = engine.commitments.list()[0];
      engine.commitments.update(suggestion.id, "dismiss");
      expect(engine.attention.details(n.id, n.interaction!.key)?.actions).toEqual([]);
      expect(store.getMessage(n.interaction!.target!.id)?.decisionCard?.rejected).toBe(true);
      engine.saveRule({ ...rule, contains: "" }, true);
      await connectors.syncConnector("gmail");
      expect(engine.commitments.list()).toHaveLength(0);
      expect(engine.snapshot().runs).toHaveLength(0);
      expect(store.listTasks()).toHaveLength(0);
    } finally {
      cleanup();
    }
  });

  test("la pausa impide ejecutar reglas y botones, y las fechas del chat usan la hora local", async () => {
    const { store, orchestrator, cleanup } = makeTestEnv();
    try {
      const engine = orchestrator.proactivity;
      engine.commitments.observeChat(
        "Mañana le mando el informe a las 14:30",
        new Date(2026, 8, 10, 15),
      );
      const c = engine.commitments.list()[0];
      expect(c.dueAt).toBe(new Date(2026, 8, 11, 14, 30).toISOString());
      engine.commitments.update(c.id, "start");
      const task = store.listTasks()[0];
      await orchestrator.handleDueTask(task);
      const n = store.getNotification(1)!;
      engine.saveRule(rule, true);
      store.updateConfig({ paused: true });
      engine.dispatch({ trigger: rule.trigger, key: "key", title: "Factura", detail: "demo" });
      expect(engine.snapshot().runs).toHaveLength(0);
      await expect(
        orchestrator.actOnNotification(n.id, n.interaction!.key, "done"),
      ).rejects.toThrow();
      store.updateConfig({ paused: false });
      store.updateTask(task.id, { dueAt: plus(25).toISOString() });
      await expect(
        orchestrator.actOnNotification(n.id, n.interaction!.key, "done"),
      ).rejects.toThrow();
      expect(store.getTask(task.id)?.status).toBe("open");
    } finally {
      cleanup();
    }
  });

  test("concentración cruza medianoche, respeta prioridades, descarta avisos vencidos y agrupa tras reinicio", () => {
    const { store, events, orchestrator, cleanup } = makeTestEnv();
    try {
      const a = orchestrator.proactivity.attention;
      const quiet = { ...a.settings, quietHours: true };
      expect(inQuietHours(quiet, new Date(2026, 1, 1, 22))).toBe(true);
      expect(inQuietHours(quiet, new Date(2026, 1, 2, 2))).toBe(true);
      expect(inQuietHours(quiet, new Date(2026, 1, 2, 8))).toBe(false);
      a.configure({ until: plus(25).toISOString() }, false, now);
      a.send({ kind: "gmail", title: "A", body: "Contenido 1" }, now);
      a.send({ kind: "github", title: "B", body: "Contenido 2" }, now);
      const t = store.createTask({ title: "Cancelar" });
      a.send(
        {
          kind: "task_due",
          title: "C",
          body: t.title,
          target: { kind: "task", id: t.id, dueAt: null },
        },
        now,
      );
      store.updateTask(t.id, { status: "done" });
      expect(store.listNotificationsSince(0).notifications).toHaveLength(0);
      a.send({ kind: "github", title: "CI", body: "Urgente", urgent: true }, now);
      expect(store.getLatestNotificationId()).toBe(1);
      const next = new Proactivity(store, events);
      next.tick(plus(24));
      expect(next.attention.snapshot(plus(24)).deferred).toBe(3);
      next.tick(plus(25));
      next.tick(plus(26));
      expect(store.getLatestNotificationId()).toBe(2);
      expect(store.getNotification(2)?.title).toBe("2 avisos agrupados");
      expect(store.getNotification(2)?.body).not.toContain("Cancelar");
    } finally {
      cleanup();
    }
  });

  test("el aprendizaje por categoría se revierte y el calendario activa y libera el modo concentración", () => {
    const { store, orchestrator, cleanup } = makeTestEnv();
    try {
      const engine = orchestrator.proactivity;
      const a = engine.attention;
      const alert = { kind: "gmail" as const, title: "Correo", body: "prueba" };
      for (let i = 1; i <= 2; i++) {
        a.send(alert, now);
        a.feedback(i, "later");
        expect(() => a.feedback(i, "later")).toThrow();
      }
      a.send(alert, now);
      expect(store.getLatestNotificationId()).toBe(2);
      expect(a.snapshot(now).grouped).toContain("gmail");
      engine.tick(plus(30));
      a.feedback(3, "useful");
      expect(a.snapshot(plus(30)).grouped).toHaveLength(0);
      store.updateConnector("gcalendar", { enabled: true });
      store.setConnectorSnapshot("calendar", {
        events: [
          {
            id: "r",
            title: "Daily",
            start: now.toISOString(),
            end: plus(45).toISOString(),
            allDay: false,
            attendees: [],
          },
        ],
      });
      engine.saveRule(
        { ...rule, trigger: "calendar.ended", contains: "", action: "commitment" },
        true,
      );
      a.configure({ meetings: true }, false, plus(31));
      a.send(alert, plus(31));
      expect(a.snapshot(plus(31)).focusReason).toBe("En reunión");
      engine.tick(plus(45));
      engine.tick(plus(46));
      expect(store.getLatestNotificationId()).toBe(4);
      expect(engine.commitments.list()).toHaveLength(1);
      expect(store.listTasks()).toHaveLength(1);
    } finally {
      cleanup();
    }
  });

  test("Android pospone una sola vez, reavisa, completa un compromiso y rechaza acciones de otro destino", async () => {
    const { store, app, orchestrator, scheduler, cleanup } = makeTestEnv();
    try {
      const engine = orchestrator.proactivity;
      engine.saveRule({ ...rule, action: "notify", trigger: "commitment.due", contains: "" }, true);
      await app.request(
        "/api/proactivity/commitments",
        post({ title: "Probar", kind: "promise", dueAt: "2000-01-01T00:00:00Z" }),
      );
      await scheduler.tick();
      const n = store.getNotification(store.getLatestNotificationId())!;
      expect(n.kind).toBe("commitment");
      expect(n.interaction?.actions).toEqual(["done", "snooze"]);
      expect(engine.snapshot().runs).toHaveLength(1);
      const path = `/api/notifications/${n.id}/action`;
      const key = n.interaction!.key;
      expect((await app.request(path, post({ action: "done", key: "bad" }))).status).toBe(409);
      expect((await app.request(path, post({ action: "approve", key }))).status).toBe(409);
      expect((await app.request(path, post({ action: "snooze", key }))).status).toBe(200);
      expect((await app.request(path, post({ action: "done", key }))).status).toBe(409);
      const after = store.listTasks()[0].dueAt!;
      expect(Date.parse(after)).toBeGreaterThan(Date.now());
      await scheduler.tick(new Date(Date.parse(after) + 1000));
      const next = store.getNotification(store.getLatestNotificationId())!;
      expect(next.id).toBeGreaterThan(n.id);
      await orchestrator.actOnNotification(next.id, next.interaction!.key, "done");
      expect(engine.commitments.list()[0].status).toBe("done");
    } finally {
      cleanup();
    }
  });

  test("Android usa el mismo circuito de aprobación, valida el token remoto y bloquea repeticiones", async () => {
    const { app, store, orchestrator, cleanup } = makeTestEnv();
    try {
      for (const action of ["approve", "reject"]) {
        const turn = await orchestrator.handleOrchestratorMessage(
          "quiero enviar mail de confirmación",
        );
        const pending = String(turn.replyMessage?.decisionCard?.payload?.actionId);
        const n = store.getNotification(store.getLatestNotificationId())!;
        const path = `/api/notifications/${n.id}`;
        const key = n.interaction!.key;
        const detail = await app.request(path + "/details", post({ key }));
        expect(await detail.text()).toContain("destinatario@ejemplo.com");
        const remote = post({ key, action });
        expect(
          (
            await app.request(path + "/action", {
              ...remote,
              headers: { ...remote.headers, "x-agente-remote-ip": "100.90.1.1" },
            })
          ).status,
        ).toBe(403);
        expect(store.getPendingAction(pending)?.status).toBe("pending");
        const responses = await Promise.all(
          [1, 2].map(() => app.request(path + "/action", post({ key, action }))),
        );
        expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
        expect(store.getPendingAction(pending)?.status).toBe(
          action === "approve" ? "executed" : "rejected",
        );
        expect(await orchestrator.rejectDecision(turn.replyMessage!.id)).toBeNull();
      }
    } finally {
      cleanup();
    }
  });
});
