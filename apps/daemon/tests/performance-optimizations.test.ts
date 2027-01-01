import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/db";
import { EventHub } from "../src/events";
import { MemoryStore } from "../src/memory/store";
import { Orchestrator } from "../src/orchestrator";
import { ModelRegistry } from "../src/runner/models";
import { AgentScheduler, computeNextCronRun } from "../src/runtime/scheduler";
import { GitHubPoller } from "../src/github/poller";
import { DreamingEngine } from "../src/memory/dreaming";
import { createHttpApp } from "../src/server";
import type { DaemonRuntimeConfig } from "../src/config";
import {
  parseMarkdownBlocks,
  sanitizeHref,
} from "../../desktop/src/lib/markdown";

describe("performance optimizations regression suite", () => {
  test("Store.listThreads batches steps and chat cleanly with and without limit", () => {
    const dir = mkdtempSync(join(tmpdir(), "agente-perf-db-"));
    try {
      const store = new Store(join(dir, "state.db"));
      const t1 = store.createThread({
        title: "Hilo 1",
        provider: "claude",
        model: "opus",
        effort: "high",
      });
      store.addThreadStep(t1.id, { tool: "bash", arg: "echo 1", output: "1", status: "done" });
      store.addThreadChat(t1.id, { role: "user", text: "hola 1" });

      const t2 = store.createThread({
        title: "Hilo 2",
        provider: "codex",
        model: "gpt-5",
        effort: "medium",
      });
      store.addThreadStep(t2.id, { tool: "read", arg: "a.ts", output: "ok", status: "done" });
      store.addThreadStep(t2.id, { tool: "edit", arg: "a.ts", output: "ok", status: "done" });
      store.addThreadChat(t2.id, { role: "assistant", text: "listo 2" });

      const all = store.listThreads();
      expect(all.length).toBe(2);
      const byId = new Map(all.map((t) => [t.id, t]));
      expect(byId.get(t1.id)?.steps.length).toBe(1);
      expect(byId.get(t1.id)?.chat.length).toBe(2); // step + user
      expect(byId.get(t2.id)?.steps.length).toBe(2);
      expect(byId.get(t2.id)?.chat.length).toBe(3); // 2 steps + assistant

      const limited = store.listThreads(1);
      expect(limited.length).toBe(1);
      expect(limited[0].steps.length).toBeGreaterThan(0);

      // Config cache invalidates properly on update & rotate
      const before = store.getConfig();
      const updated = store.updateConfig({ name: "KodaFast", maxConcurrentThreads: 6 });
      expect(updated.name).toBe("KodaFast");
      expect(store.getConfig().name).toBe("KodaFast");
      expect(store.getConfig().maxConcurrentThreads).toBe(6);
      const rotated = store.rotateRemoteToken();
      expect(rotated.remoteToken).not.toBe(before.remoteToken);
      expect(store.getConfig().remoteToken).toBe(rotated.remoteToken);

      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("computeNextCronRun fast jump matches exact schedule semantics", () => {
    const base = new Date(2027, 0, 1, 10, 15, 0, 0); // Jan 1, 2027 10:15 local
    const nextDaily = computeNextCronRun("30 8 * * *", base);
    expect(nextDaily).not.toBeNull();
    const d1 = new Date(nextDaily!);
    expect(d1.getFullYear()).toBe(2027);
    expect(d1.getMonth()).toBe(0);
    expect(d1.getDate()).toBe(2);
    expect(d1.getHours()).toBe(8);
    expect(d1.getMinutes()).toBe(30);

    const nextDec = computeNextCronRun("0 9 15 12 *", base);
    expect(nextDec).not.toBeNull();
    const d2 = new Date(nextDec!);
    expect(d2.getMonth()).toBe(11);
    expect(d2.getDate()).toBe(15);
    expect(d2.getHours()).toBe(9);
    expect(d2.getMinutes()).toBe(0);

    const nextStep = computeNextCronRun("*/15 * * * *", base);
    expect(nextStep).not.toBeNull();
    const d3 = new Date(nextStep!);
    expect(d3.getHours()).toBe(10);
    expect(d3.getMinutes()).toBe(30);

    // Impossible calendar date (Feb 31) returns null quickly
    expect(computeNextCronRun("0 9 31 2 *", base)).toBeNull();
    expect(computeNextCronRun("invalid cron", base)).toBeNull();
  });

  test("HTTP API compresses large JSON responses with gzip when accepted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agente-perf-http-"));
    try {
      const runtime: DaemonRuntimeConfig = {
        port: 3742,
        dbPath: join(dir, "state.db"),
        demoMode: true,
        worktreesRoot: join(dir, "worktrees"),
        orchestratorDir: join(dir, "orch"),
        memoryDir: join(dir, "memory"),
        apkPath: join(dir, "missing.apk"),
      };
      const store = new Store(runtime.dbPath);
      const events = new EventHub();
      const memory = new MemoryStore(runtime.memoryDir);
      const models = new ModelRegistry({ demoMode: true });
      const orchestrator = new Orchestrator(store, events, runtime, models, memory);
      const dreaming = new DreamingEngine(store, memory, events, runtime, models, () => {});
      const poller = new GitHubPoller(store, async () => {}, () => {});
      const scheduler = new AgentScheduler(store, {
        onScheduleDue: async () => {},
        onGoalDue: async () => {},
        onSchedulesUpdated: () => {},
        onGoalsUpdated: () => {},
      });
      for (let i = 0; i < 15; i++) {
        store.addOrchestratorMessage({
          role: "bot",
          text: `Respuesta #${i} `.repeat(20),
        });
      }

      const app = createHttpApp({
        store,
        events,
        orchestrator,
        poller,
        models,
        memory,
        dreaming,
        scheduler,
        runtime,
      });

      const plainRes = await app.fetch(new Request("http://127.0.0.1:3742/api/snapshot"));
      expect(plainRes.headers.get("content-encoding")).toBeNull();
      const plainBytes = new Uint8Array(await plainRes.arrayBuffer());

      const gzRes = await app.fetch(
        new Request("http://127.0.0.1:3742/api/snapshot", {
          headers: { "Accept-Encoding": "gzip, deflate" },
        }),
      );
      expect(gzRes.headers.get("content-encoding")).toBe("gzip");
      const gzBytes = new Uint8Array(await gzRes.arrayBuffer());
      expect(gzBytes.byteLength).toBeLessThan(plainBytes.byteLength * 0.5);

      const inflated = Bun.gunzipSync(gzBytes);
      expect(Buffer.from(inflated).toString("utf8")).toBe(
        Buffer.from(plainBytes).toString("utf8"),
      );

      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("RichText Markdown parser supports CommonMark + GFM and blocks unsafe URLs", () => {
    const blocks = parseMarkdownBlocks(
      [
        "# Título",
        "",
        "> Cita",
        "",
        "| Col A | Col B |",
        "| :--- | ---: |",
        "| 1 | 2 |",
        "",
        "- [x] Hecho",
        "  - Subitem",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "",
        "---",
      ].join("\n"),
    );

    expect(blocks.map((b) => b.type)).toEqual([
      "heading",
      "blockquote",
      "table",
      "list",
      "code",
      "hr",
    ]);
    const table = blocks[2];
    expect(table.type === "table" && table.aligns).toEqual(["left", "right"]);
    const list = blocks[3];
    expect(list.type === "list" && list.items[0].checked).toBe(true);
    expect(list.type === "list" && list.items[0].children?.[0].items[0].text).toBe("Subitem");

    expect(sanitizeHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(sanitizeHref("mailto:test@example.com")).toBe("mailto:test@example.com");
    expect(sanitizeHref("javascript:alert(1)")).toBeNull();
    expect(sanitizeHref("  JaVaScRiPt:alert(1)")).toBeNull();
    expect(sanitizeHref("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeHref("vbscript:msgbox(1)")).toBeNull();
  });
});
