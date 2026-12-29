import { describe, expect, test } from "bun:test";
import { isTailscaleIpv4 } from "../src/config";
import { Store } from "../src/db";
import { EventHub } from "../src/events";
import {
  detectPrChanges,
  GitHubPoller,
  type PrSnapshot,
} from "../src/github/poller";
import { isAllowedApprovalCommand, Orchestrator } from "../src/orchestrator";
import { buildProviderCommand, parseStreamLine } from "../src/runner/providers";
import { authorizeRemoteRequest, createHttpApp } from "../src/server";

function makeTestEnv() {
  const store = new Store(":memory:");
  const events = new EventHub();
  const runtime = {
    port: 3742,
    dbPath: ":memory:",
    demoMode: true,
    worktreesRoot: "/tmp/agente-proactivo-test-wt",
  };
  const orchestrator = new Orchestrator(store, events, runtime);
  const poller = new GitHubPoller(
    store,
    (ch) => orchestrator.handleGitHubChange(ch),
    () => {},
  );
  const app = createHttpApp({ store, events, orchestrator, poller, runtime });
  return { store, events, orchestrator, poller, app };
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
    const { store } = makeTestEnv();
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
    store.close();
  });
});

describe("CLI providers & stream parser", () => {
  test("builds Claude Code CLI args with model, effort, and --resume", () => {
    const cmd = buildProviderCommand({
      provider: "claude",
      model: "opus-4-6",
      effort: "high",
      prompt: "Diagnostica PR #142",
      sessionId: "ses_1234",
      readOnly: true,
    });
    expect(cmd.binary).toBe("claude");
    expect(cmd.args).toContain("--output-format");
    expect(cmd.args).toContain("stream-json");
    expect(cmd.args).toContain("claude-opus-4-6");
    expect(cmd.args).toContain("--effort");
    expect(cmd.args).toContain("high");
    expect(cmd.args).toContain("--resume");
    expect(cmd.args).toContain("ses_1234");
    expect(cmd.args).toContain("--permission-mode");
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
  test("supports config update, watched PR CRUD, orchestrator chat, and in-thread replies", async () => {
    const { app, store } = makeTestEnv();

    // 1. Update bot name & sphere finish
    const cfgRes = await app.request("/api/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Charlie", finish: "porcelana" }),
    });
    expect(cfgRes.status).toBe(200);
    const cfgBody = (await cfgRes.json()) as { config: { name: string; finish: string } };
    expect(cfgBody.config.name).toBe("Charlie");
    expect(cfgBody.config.finish).toBe("porcelana");

    // 2. Add a watched PR
    const watchRes = await app.request("/api/watched", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spec: "ezeoli88/agente-proactivo#18" }),
    });
    expect(watchRes.status).toBe(201);

    // 3. Send message to Orchestrator -> spawns a thread
    const msgRes = await app.request("/api/orchestrator/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Revisa el PR #18" }),
    });
    expect(msgRes.status).toBe(201);
    const msgBody = (await msgRes.json()) as { thread: { id: string } };
    expect(msgBody.thread.id).toBeTruthy();

    await Bun.sleep(450);

    // 4. Reply directly inside that thread with updated effort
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

    // 5. Verify snapshot contains updated thread & chat messages
    const snapRes = await app.request("/api/snapshot");
    expect(snapRes.status).toBe(200);
    const snap = (await snapRes.json()) as {
      config: { name: string };
      watched: unknown[];
      threads: Array<{ id: string; effort: string; chat: unknown[] }>;
    };
    expect(snap.config.name).toBe("Charlie");
    expect(snap.watched.length).toBe(1);
    const thread = snap.threads.find((t) => t.id === msgBody.thread.id)!;
    expect(thread.effort).toBe("max");
    expect(thread.chat.length).toBeGreaterThanOrEqual(2);

    store.close();
  });
});
