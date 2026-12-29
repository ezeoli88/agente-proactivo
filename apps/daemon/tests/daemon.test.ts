import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isTailscaleIpv4 } from "../src/config";
import { Store } from "../src/db";
import { EventHub } from "../src/events";
import { GitHubIdentityService } from "../src/github/identity";
import {
  detectPrChanges,
  GitHubPoller,
  type PrSnapshot,
} from "../src/github/poller";
import { DreamingEngine, parseMemoryUpdates } from "../src/memory/dreaming";
import { MemoryStore } from "../src/memory/store";
import {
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
    onScheduleDue: (sch) => orchestrator.handleScheduleExecution(sch),
    onGoalDue: (goal) => orchestrator.handleGoalReview(goal, "goal"),
    onSchedulesUpdated: () =>
      events.emit({ type: "schedules.updated", data: store.listSchedules() }),
    onGoalsUpdated: () =>
      events.emit({ type: "goals.updated", data: store.listGoals() }),
  });
  orchestrator.attachServices({ dreaming, github });

  const app = createHttpApp({
    store,
    events,
    orchestrator,
    poller,
    github,
    models,
    memory,
    dreaming,
    scheduler,
    runtime,
  });

  const cleanup = () => {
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
    poller,
    app,
    cleanup,
  };
}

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

    // Wait for both remaining turns to finish
    await Bun.sleep(250);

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
