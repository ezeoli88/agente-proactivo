import { test, expect, afterEach } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createFallbackCatalogMap } from "@agente-proactivo/shared";
import { Store } from "../src/db";
import { Missions } from "../src/runtime/missions";
import { performanceSettings, report } from "../src/runtime/performance";
import { EventHub } from "../src/events";
import { git } from "../src/runner/delivery";
import { runCommand } from "../src/runner/spawn";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
async function setup(fail = false) {
  const root = mkdtempSync(join(tmpdir(), "koda-sequence-"));
  const store = new Store(":memory:");
  cleanups.push(() => {
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const source = join(root, "base");
  mkdirSync(source);
  await git(source, ["init", "-b", "main"]);
  await git(source, ["status", "--porcelain"]);
  writeFileSync(
    join(source, "package.json"),
    JSON.stringify({ packageManager: "bun@1.0.0", scripts: { test: "bun check.js" } }),
  );
  writeFileSync(
    join(source, "check.js"),
    'if(await Bun.file("result.txt").text()!=="ok")process.exit(1)',
  );
  await git(source, ["add", "-A"]);
  await git(source, [
    "-c",
    "user.name=Koda",
    "-c",
    "user.email=qa@example.org",
    "commit",
    "-m",
    "base",
  ]);
  const repositories = [];
  for (const name of ["api", "web"]) {
    const dir = join(root, name);
    await git(root, ["clone", "--no-hardlinks", source, dir]);
    await git(dir, ["status", "--porcelain"]);
    await git(dir, ["config", "user.name", "Koda"]);
    await git(dir, ["config", "user.email", "qa@example.org"]);
    const w = store.addWatched({ repo: "demo/" + name, localPath: dir });
    repositories.push({ watchId: w.id, assignment: "Adaptar " + name });
  }
  const runtime = {
    demoMode: false,
    port: 0,
    dbPath: ":memory:",
    worktreesRoot: join(root, "work"),
    orchestratorDir: root,
    memoryDir: root,
    apkPath: "",
  };
  const prompts: string[] = [];
  const runs: string[] = [];
  const external: string[] = [];
  const engine = new Missions(store, new EventHub(), runtime, {
    catalogs: createFallbackCatalogMap,
    overBudget: () => false,
    notify() {},
    stop() {},
    deliveryRunner: (bin, args, opts) => {
      if (bin === "bun" || (bin === "git" && args.includes("diff")))
        return runCommand(bin, args, opts);
      external.push(bin);
      throw new Error("No se permite publicar en la prueba");
    },
    schedule(thread, prompt, run) {
      if (run.phase === "execute") {
        prompts.push(prompt);
        runs.push(thread.repo!);
        writeFileSync(join(thread.worktreePath!, "result.txt"), fail ? "broken" : "ok");
      }
      queueMicrotask(() =>
        engine.finish(
          thread.id,
          true,
          JSON.stringify({
            verdict: "pass",
            summary: "Contrato del importe",
            evidence: "campo totalCents",
          }),
        ),
      );
    },
  });
  const input = {
    title: "Precios",
    objective: "Sincronizar el contrato",
    criteria: "El total coincide",
    repositories,
  };
  const wait = async (id: string) => {
    for (let i = 0; i < 1300; i++) {
      const row = engine.get(id);
      if (!["running", "draft"].includes(row.status) && !engine.deliveries.busy(id)) return row;
      await Bun.sleep(30);
    }
    throw new Error("La secuencia no terminó");
  };
  return { store, engine, input, prompts, runs, external, wait, root };
}
test("dos repositorios distintos, evidencia compartida, gasto y publicación separada", async () => {
  const { store, engine, input, prompts, runs, external, wait, root } = await setup();
  performanceSettings(store, { adaptive: true, savedMinutesPerMission: 25 });
  const [a, b] = engine.createSequence(input);
  expect(() => engine.control(b.id, "start")).toThrow("Primero");
  expect(() => engine.control(a.id, "start", { autoVerify: false })).toThrow();
  expect(() => engine.control(a.id, "start", { watchId: b.watchId })).toThrow();
  engine.control(a.id, "start");
  const first = await wait(a.id);
  expect(first.status).toBe("done");
  expect(first.runs[0].route?.complexity).toBe("alta");
  const last = await wait(b.id);
  expect(last.status).toBe("done");
  expect(last.delivery?.status).toBe("verified");
  expect(last.sequence?.handoff?.[0].tree).toBe(first.delivery?.report.tree);
  expect(first.workspace).not.toBe(last.workspace);
  expect(runs).toEqual(["demo/api", "demo/web"]);
  expect(prompts[1]).toContain("totalCents");
  expect(prompts[1]).toContain("bun run test");
  expect(existsSync(join(root, "api", "result.txt"))).toBe(false);
  expect(existsSync(join(root, "web", "result.txt"))).toBe(false);
  expect(report(store, 1)).toMatchObject({ missions: 1, verified: 2, estimatedMinutes: 25 });
  expect(() => engine.deliveries.start(a.id, { action: "verify" })).toThrow();
  engine.deliveries.start(a.id, {
    action: "prepare",
    title: "Precios API",
    body: "Evidencia",
    target: "main",
  });
  const prepared = await wait(a.id);
  expect(prepared.delivery?.status).toBe("pending");
  expect(engine.get(b.id).delivery?.draft).toBeUndefined();
  const draft = prepared.delivery!.draft!;
  writeFileSync(join(last.workspace!, "result.txt"), "otro");
  engine.deliveries.start(a.id, {
    action: "publish",
    commit: draft.commit,
    approvalId: draft.approvalId,
  });
  expect((await wait(a.id)).delivery?.message).toContain("Cambió la entrega");
  expect(external).toHaveLength(0);
}, 60000);
test("un fallo en la primera verificación detiene la secuencia y la cancelación alcanza los pasos pendientes", async () => {
  const { engine, input, runs, wait } = await setup(true);
  const [a, b] = engine.createSequence(input);
  engine.control(a.id, "start");
  const first = await wait(a.id);
  expect(first.delivery?.status).toBe("failed");
  expect(engine.get(b.id).status).toBe("draft");
  expect(runs).toEqual(["demo/api"]);
  expect(() => engine.control(b.id, "start")).toThrow();
  expect(() => engine.control(b.id, "cancel")).toThrow();
  engine.control(a.id, "cancel");
  expect(engine.get(b.id).status).toBe("cancelled");
}, 45000);
test("no crea borradores parciales al repetir un clon o faltar una asignación", async () => {
  const { engine, input, store, root } = await setup();
  const first = input.repositories[0];
  const alias = store.addWatched({ repo: "demo/otro", localPath: join(root, "api") });
  for (const invalid of [
    [first],
    [first, first],
    [first, { ...first, watchId: alias.id }],
    [first, { ...input.repositories[1], assignment: "" }],
  ]) {
    expect(() => engine.createSequence({ ...input, repositories: invalid })).toThrow();
  }
  expect(engine.list()).toHaveLength(0);
}, 25000);
