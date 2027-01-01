import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createFallbackCatalogMap, type Mission } from "@agente-proactivo/shared";
import { git, workspace, checkCommands, type Run } from "../src/runner/delivery";
import { runCommand } from "../src/runner/spawn";
import { Missions } from "../src/runtime/missions";
import { EventHub } from "../src/events";
import { Store } from "../src/db";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
const result = (stdout: string, exitCode = 0) => ({
  stdout,
  stderr: "",
  exitCode,
  timedOut: false,
  durationMs: 1,
});
const prepare = {
  action: "prepare" as const,
  title: "Cambiar resultado",
  target: "main",
  body: "Se comprobó el resultado.",
};
async function fixture(
  auto = true,
  fail: boolean | "always" | "removed" = false,
  repairLimit = 0,
  pr = false,
) {
  const home = mkdtempSync(join(tmpdir(), "ap-test-"));
  const store = new Store(":memory:");
  cleanups.push(() => {
    store.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const origin = join(home, "seed");
  const repo = join(home, "work");
  mkdirSync(origin);
  await git(origin, ["init", "-b", "main"]);
  await git(origin, ["status", "--porcelain"]);
  writeFileSync(
    join(origin, "package.json"),
    JSON.stringify({
      name: "check",
      packageManager: "bun@1.0.0",
      scripts: { test: "bun check.js", build: "bun build.js" },
    }),
  );
  writeFileSync(join(origin, "value.txt"), "old\n");
  writeFileSync(
    join(origin, "check.js"),
    'if((await Bun.file("value.txt").text()).trim()!=="new"){console.error("Expected value.txt nuevo token=privado");process.exit(3)}console.log("value OK");',
  );
  writeFileSync(
    join(origin, "build.js"),
    'await Bun.write("output","output");console.log("build OK");',
  );
  await git(origin, ["add", "-A"]);
  await git(origin, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "-m",
    "seed",
  ]);
  await git(home, ["clone", "--no-hardlinks", origin, repo]);
  await git(repo, ["status", "--porcelain"]);
  await git(repo, ["config", "user.name", "Test"]);
  await git(repo, ["config", "user.email", "test@example.org"]);
  await git(repo, ["remote", "set-url", "origin", "https://github.com/example/koda-test.git"]);
  const watched = store.addWatched({ repo: "example/koda-test", localPath: repo });
  const root = join(home, "wt");
  const runtime = {
    port: 0,
    dbPath: ":memory:",
    demoMode: false,
    worktreesRoot: root,
    orchestratorDir: home,
    memoryDir: home,
    apkPath: "",
  };
  const network: string[] = [];
  let remoteBase = await git(repo, ["rev-parse", "HEAD"]);
  let pushed = "",
    prError = false;
  const runner: Run = async (bin, args, opts) => {
    if (bin === "bun" || (bin === "git" && args.includes("diff")))
      return runCommand(bin, args, opts);
    // The test never invokes a remote Git command or the actual GitHub CLI.
    network.push([bin, ...args].join(" "));
    if (pr && bin === "gh" && args[1] === "view")
      return result(
        JSON.stringify({
          number: 12,
          state: "OPEN",
          isCrossRepository: false,
          headRefName: "feat/cart",
          baseRefName: "main",
          headRefOid: pushed || remoteBase,
        }),
      );
    if (pr && bin === "git" && args.includes("ls-remote") && args.at(-1) === "refs/heads/feat/cart")
      return result((pushed || remoteBase) + "\trefs/heads/feat/cart");
    if (bin === "git" && args.includes("ls-remote") && args.at(-1) === "refs/heads/main")
      return result(remoteBase + "\trefs/heads/main");
    if (bin === "git" && args.includes("ls-remote"))
      return result(pushed ? pushed + "\t" + args.at(-1) : "");
    if (bin === "git" && args.includes("push")) {
      pushed = args.at(-1)!.split(":")[0];
      return result("");
    }
    if (bin === "gh" && args[1] === "list") return result("[]");
    if (bin === "gh" && args[1] === "create")
      return prError ? result("", 1) : result("https://github.com/example/koda-test/pull/12");
    throw Error("Comando inesperado");
  };
  let executions = 0;
  const engine = new Missions(store, new EventHub(), runtime, {
    catalogs: createFallbackCatalogMap,
    overBudget: () => false,
    stop: () => {},
    notify: () => {},
    deliveryRunner: runner,
    schedule(thread, _text, run) {
      if (run.phase === "execute") {
        executions++;
        writeFileSync(
          join(thread.worktreePath!, "value.txt"),
          fail === "always" || (fail && executions === 1) ? "bad\n" : "new\n",
        );
        writeFileSync(join(thread.worktreePath!, "new.txt"), "include untracked\n");
        if (fail === "removed" && executions > 1)
          writeFileSync(
            join(thread.worktreePath!, "package.json"),
            JSON.stringify({ packageManager: "bun@1.0.0", scripts: { build: "bun build.js" } }),
          );
      }
      queueMicrotask(() =>
        engine.finish(
          thread.id,
          true,
          JSON.stringify({ verdict: "pass", summary: "OK", evidence: "value.txt" }),
        ),
      );
    },
  });
  const step = { title: "Actualizar", criteria: "Valor nuevo" };
  if (pr) {
    engine.fromRule(
      {
        id: "regla",
        name: "Revisión",
        enabled: true,
        lastRunAt: null,
        trigger: "github.review_feedback",
        action: "mission",
        template: "Corregir {titulo}",
        cooldownMinutes: 0,
        delayHours: 0,
        exactMatch: "repo",
        contains: watched.repo,
        mission: { criteria: step.criteria, autoStart: true, repairLimit, watchId: watched.id },
      },
      {
        trigger: "github.review_feedback",
        key: "ev",
        title: "Carrito",
        detail: "Falla del carrito",
        watchId: watched.id,
        repo: watched.repo,
        pr: { number: 12, branch: "feat/cart", base: "main", sha: remoteBase },
      },
      "Corregir carrito",
    );
  } else {
    engine.create({ ...step, objective: "Validar", watchId: watched.id, stages: [step] });
  }
  const id = engine.list()[0].id;
  const wait = async () => {
    for (let n = 0; n < 1100; n++) {
      const m = engine.get(id);
      if (m.status !== "running" && !engine.deliveries.busy(id)) return m;
      await Bun.sleep(35);
    }
    throw Error("Tiempo de prueba agotado");
  };
  if (!pr) engine.control(id, "start", { autoVerify: auto, repairLimit });
  const m = await wait();
  if (m.status === "blocked") throw Error(m.reason ?? "bloqueada");
  return {
    engine,
    m,
    wait,
    network,
    root,
    repo,
    setBase: (value: string) => {
      remoteBase = value;
    },
    setError: (v: boolean) => {
      prError = v;
    },
    start: engine.deliveries.start.bind(engine.deliveries, id),
  };
}
function approve(m: Mission) {
  const d = m.delivery!.draft!;
  return { action: "publish" as const, commit: d.commit, approvalId: d.approvalId };
}
test("repara un fallo real, repite la revisión y conserva una solución verificada del repositorio", async () => {
  const { engine, m, network } = await fixture(true, true, 1);
  expect(m.delivery?.status).toBe("verified");
  expect(m.runs.map((r) => r.phase)).toEqual([
    "execute",
    "review",
    "validate",
    "execute",
    "review",
    "validate",
  ]);
  expect(m.repairHistory?.length).toBe(1);
  expect(m.repairHistory?.[0].automatic).toBe(true);
  expect(m.delivery?.previous).toHaveLength(1);
  const memory = engine.deliveries.solutions;
  const saved = memory.list(m.repo!);
  expect(saved).toHaveLength(1);
  expect(saved[0].diagnosis).toContain("value.txt");
  expect(JSON.stringify(saved)).not.toContain("privado");
  expect(memory.list("otro/repo")).toEqual([]);
  expect(
    memory.relevant({ ...m, phase: "execute", title: "Expected value.txt", repairHistory: [] }),
  ).toEqual(saved);
  expect(memory.relevant({ ...m, phase: "execute", repo: "otro/repo" })).toEqual([]);
  expect(memory.forget("otro/repo", saved[0].id)).toBe(false);
  expect(memory.forget(m.repo!, saved[0].id)).toBe(true);
  expect(memory.list(m.repo!)).toEqual([]);
  expect(network).toEqual([]);
}, 60000);
test("se detiene al agotar el límite, sin registrar soluciones falsas", async () => {
  const { engine, m } = await fixture(true, "always", 2);
  expect(m.delivery?.status).toBe("failed");
  expect(m.repairHistory).toHaveLength(2);
  expect(m.runs.filter((r) => r.phase === "execute")).toHaveLength(3);
  expect(engine.deliveries.solutions.list(m.repo!)).toHaveLength(0);
}, 60000);
test("eliminar el comando que falló no cuenta como reparar el defecto", async () => {
  const { engine, m } = await fixture(true, "removed", 2);
  expect(m.delivery?.status).toBe("failed");
  expect(m.delivery?.message).toContain("Falta repetir");
  expect(m.repairHistory).toHaveLength(1);
  expect(engine.deliveries.solutions.list(m.repo!)).toEqual([]);
}, 60000);
test("prepara una corrección al PR original, bloquea cambios de rama y exige reaprobación", async () => {
  const { start, m, wait, setBase, network } = await fixture(true, false, 0, true);
  expect(m.delivery?.status).toBe("pending");
  expect(m.delivery?.draft).toMatchObject({ updatePr: 12, target: "feat/cart" });
  expect(network.some((n) => n.includes(" push "))).toBe(false);
  setBase("e".repeat(40));
  start(approve(m));
  const stale = await wait();
  expect(stale.delivery?.message).toContain("cambió");
  expect(network.some((n) => n.includes(" push "))).toBe(false);
  expect(() => start(approve(m))).toThrow();
  setBase(m.baseCommit!);
  start(approve(stale));
  const done = await wait();
  expect(done.delivery?.status).toBe("published");
  expect(done.delivery?.draft?.url).toBe("https://github.com/example/koda-test/pull/12");
  expect(network.filter((n) => n.includes(" push "))).toHaveLength(1);
  expect(network.find((n) => n.includes(" push "))).toEndWith(":refs/heads/feat/cart");
  expect(
    network.some((n) => n.includes("pr create") || n.includes("--force") || n.includes("merge")),
  ).toBe(false);
}, 60000);
test("no envía los commits locales que quedan fuera del diff aprobado", async () => {
  const { start, wait, setBase, network } = await fixture();
  start(prepare);
  const pending = await wait();
  setBase("f".repeat(40));
  start(approve(pending));
  expect((await wait()).delivery?.message).toContain("base");
  expect(network.some((command) => command.includes(" push "))).toBe(false);
}, 30000);
test("pruebas y build reales en una copia, commit separado, aprobación única y PR borrador", async () => {
  const { start, network, m, repo, wait } = await fixture();
  if (m.delivery?.status !== "verified") throw Error(JSON.stringify(m.delivery));
  const work = m.workspace!;
  expect(m.delivery.report.diff).toContain("include untracked");
  expect(m.delivery.report.checks.find((c) => c.command === "bun run test")?.output).toContain(
    "value OK",
  );
  expect(m.delivery.report.checks.find((c) => c.command === "bun run build")?.output).toContain(
    "build OK",
  );
  expect(existsSync(join(work, "output"))).toBe(false);
  expect(readFileSync(join(repo, "value.txt"), "utf8").trim()).toBe("old");
  expect(await git(repo, ["status", "--porcelain"])).toBe("");
  expect(await git(work, ["diff", "--cached", "--name-only"])).toBe("");
  start(prepare);
  const local = await wait();
  if (!local.delivery?.draft) throw Error(JSON.stringify(local.delivery));
  const draft = local.delivery.draft;
  expect(await git(work, ["show", draft.commit + ":new.txt"])).toContain("include untracked");
  expect(await git(work, ["rev-parse", "HEAD"])).toBe(m.baseCommit!);
  const approval = approve(local);
  expect(() => start({ ...approval, approvalId: "stale" })).toThrow();
  expect(() => start({ ...approval, commit: "other" })).toThrow();
  expect(network).toHaveLength(0);
  start(approval);
  expect(() => start(approval)).toThrow();
  const done = await wait();
  expect(done.delivery?.draft?.url).toBe("https://github.com/example/koda-test/pull/12");
  expect(network.filter((n) => n.includes(" push "))).toHaveLength(1);
  expect(network.some((n) => n.startsWith("gh pr create --draft"))).toBe(true);
  expect(() => start(approval)).toThrow();
}, 30000);
test("una prueba fallida bloquea el commit hasta corregir y validar otra vez", async () => {
  const { start, m, wait } = await fixture(true, true);
  expect(m.delivery?.status).toBe("failed");
  expect(m.status).toBe("verification");
  expect(m.delivery?.report.checks.some((c) => c.exitCode !== 0)).toBe(true);
  expect(() => start(prepare)).toThrow();
  start({ action: "repair" });
  const fixed = await wait();
  expect(fixed.delivery?.status).toBe("verified");
  expect(fixed.runs).toHaveLength(6);
}, 30000);
test("verificación manual, cambios tardíos y rechazo no publican nada", async () => {
  const { start, network, m, wait } = await fixture(false);
  expect(m.status).toBe("verification");
  expect(m.delivery).toBeUndefined();
  start({ action: "verify" });
  await wait();
  start(prepare);
  const pending = await wait();
  const approval = approve(pending);
  writeFileSync(join(m.workspace!, "new.txt"), "otra versión\n");
  start(approval);
  const changed = await wait();
  expect(changed.delivery?.message).toContain("cambió");
  expect(network).toHaveLength(0);
  expect(() => start(approval)).toThrow();
  start({ ...approve(changed), action: "reject" });
  expect(() => start(approve(changed))).toThrow();
  start(prepare);
  expect((await wait()).delivery?.message).toContain("cambió");
  expect(network).toHaveLength(0);
}, 30000);
test("un fallo al crear el PR necesita otra aprobación y no duplica el push", async () => {
  const { start, network, wait, setError } = await fixture();
  start(prepare);
  const local = await wait();
  setError(true);
  start(approve(local));
  const retry = await wait();
  expect(retry.delivery?.draft?.pushed).toBe(true);
  expect(retry.delivery?.status).toBe("pending");
  expect(() => start(approve(local))).toThrow();
  setError(false);
  start(approve(retry));
  expect((await wait()).delivery?.status).toBe("published");
  expect(network.filter((n) => n.includes(" push "))).toHaveLength(1);
}, 30000);
test("rechaza rutas ajenas, misiones simuladas y secretos antes de ejecutar scripts", async () => {
  const { m, root, repo, start, wait } = await fixture(false);
  for (const change of [
    { workspace: repo },
    { simulated: true },
    { branch: "main" },
    { id: "../work" },
  ]) {
    await expect(workspace({ ...m, ...change }, root, repo)).rejects.toThrow();
  }
  writeFileSync(join(m.workspace!, ".env"), "PRIVATE=example");
  start({ action: "verify" });
  const failed = await wait();
  expect(failed.delivery?.message).toContain("sensible");
  expect(failed.delivery?.report.checks).toHaveLength(0);
  expect(failed.delivery?.report.diff).toBeUndefined();
  expect(checkCommands(resolve(root))).toEqual([]);
}, 30000);
test("una pausa interrumpe la verificación y el destino equivocado bloquea la publicación", async () => {
  const { m, engine, repo, wait, start, network } = await fixture(false);
  start({ action: "verify" });
  engine.pauseAll();
  expect((await wait()).delivery?.status).toBe("failed");
  start({ action: "verify" });
  await wait();
  start(prepare);
  const pending = await wait();
  await git(repo, ["status", "--porcelain"]);
  await git(repo, ["remote", "set-url", "origin", "https://github.com/example/distinto.git"]);
  start(approve(pending));
  const blocked = await wait();
  expect(blocked.delivery?.message).toContain("origin");
  expect(network).toHaveLength(0);
}, 30000);
