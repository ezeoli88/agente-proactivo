import { describe, test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFallbackCatalogMap,
  type MissionRun,
  type AgentThread,
} from "@agente-proactivo/shared";
import { Store } from "../src/db";
import { EventHub } from "../src/events";
import { Missions } from "../src/runtime/missions";
import { Proactivity } from "../src/runtime/proactivity";
import { missionTeam, stagesFrom, verdictFrom } from "../src/runtime/mission-protocol";
import { buildProviderCommand } from "../src/runner/providers";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
const one = { title: "Preparar informe", criteria: "Adjuntar evidencia" };
const input = { ...one, objective: "Documentar avances", stages: [one] };
const pass = JSON.stringify({ verdict: "pass", summary: "Verificado", evidence: "captura 1" });
const changes = JSON.stringify({
  verdict: "changes",
  summary: "Revisar",
  evidence: "Falta el total",
  correction: "Sumá los tres importes",
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "mission-tests-"));
  const runtime = {
    demoMode: false,
    port: 0,
    dbPath: join(dir, "test.db"),
    worktreesRoot: join(dir, "wt"),
    orchestratorDir: dir,
    memoryDir: dir,
    apkPath: "",
  };
  const events = new EventHub();
  let store = new Store(runtime.dbPath);
  cleanups.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const queue: { thread: AgentThread; prompt: string; run: MissionRun }[] = [];
  const host = {
    catalogs: createFallbackCatalogMap,
    overBudget: () => false,
    notify: () => {},
    stop: () => {},
    schedule: (thread: AgentThread, prompt: string, run: MissionRun) => {
      queue.push({ thread, prompt, run });
    },
  };
  const engine = new Missions(store, events, runtime, host);
  return {
    engine,
    store,
    queue,
    host,
    restart: () => {
      store.close();
      store = new Store(runtime.dbPath);
      return new Missions(store, events, runtime, host);
    },
    reply: async (text: string, ok = true) => {
      const id = queue.at(-1)!.thread.id;
      engine.finish(id, ok, text);
      await Promise.resolve();
      return id;
    },
  };
}
describe("misiones persistentes", () => {
  test("la regla inicia una sola vez por evento, respeta pausa, tope horario y presupuesto", () => {
    const { store, engine, queue, host, restart } = fixture();
    const proactive = new Proactivity(store, new EventHub(), (r, e, t) => engine.fromRule(r, e, t));
    const config = {
      name: "Recibo",
      trigger: "gmail.received" as const,
      contains: "a@example.org",
      exactMatch: "sender" as const,
      action: "mission" as const,
      template: "Ver {titulo}",
      delayHours: 0,
      cooldownMinutes: 0,
      mission: { criteria: "Informe de gastos", autoStart: true },
    };
    proactive.saveRule(config, true);
    const event = {
      trigger: "gmail.received" as const,
      key: "m1",
      title: "Aviso",
      sender: "a@example.org",
      detail: "recibo",
    };
    proactive.dispatch({ ...event, sender: "b@example.org" });
    expect(engine.list()).toHaveLength(0);
    store.updateConfig({ paused: true });
    proactive.dispatch(event);
    expect(engine.list()).toHaveLength(0);
    store.updateConfig({ paused: false });
    host.overBudget = () => true;
    proactive.dispatch({ ...event, key: "limite" });
    expect(engine.list()[0].reason).toContain("presupuesto");
    host.overBudget = () => false;
    for (const key of ["m1", "m1", "m2", "m3", "m4"]) proactive.dispatch({ ...event, key });
    expect(queue).toHaveLength(3);
    expect(queue[0].prompt).toContain("Solo lectura");
    expect(engine.list().filter((m) => m.status === "draft")).toHaveLength(2);
    expect(engine.list().some((m) => m.reason?.includes("tres inicios"))).toBe(true);
    expect(
      restart()
        .list()
        .filter((m) => m.status === "paused"),
    ).toHaveLength(3);
  });
  test("planifica sin ejecutar, valida cada dependencia en sesiones distintas y conserva la evidencia", async () => {
    const { engine, queue, reply, restart, store } = fixture();
    const goal = store.createGoal({ title: "Informe" });
    const { id } = engine.create({ ...input, goalId: goal.id, stages: [] });
    engine.control(id, "start");
    expect(queue[0].run.phase).toBe("plan");
    await reply(JSON.stringify({ stages: [one, { ...one, dependsOn: [1] }] }));
    expect(engine.get(id).status).toBe("draft");
    expect(queue).toHaveLength(1);
    engine.control(id, "start");
    for (let i = 0; i < 6; i++) await reply(pass);
    expect(queue.map((q) => q.run.phase)).toEqual([
      "plan",
      "execute",
      "review",
      "validate",
      "execute",
      "review",
      "validate",
    ]);
    expect(new Set(queue.map((q) => q.thread.id)).size).toBe(7);
    expect(new Set(queue.slice(1).map((q) => q.thread.worktreePath)).size).toBe(1);
    expect(queue[4].prompt).toContain("captura 1");
    expect(store.getGoal(goal.id)?.progressNote).toContain("2/2");
    expect(restart().get(id).status).toBe("done");
  });
  test("corrige ante objeciones, revisa de nuevo y frena tras dos correcciones", async () => {
    const { engine, queue, reply } = fixture();
    const { id } = engine.create(input);
    engine.control(id, "start");
    for (let i = 0; i < 3; i++) {
      await reply(pass);
      await reply(changes);
      if (i < 2) expect(queue.at(-1)?.prompt).toContain("Sumá los tres importes");
    }
    expect(queue).toHaveLength(6);
    expect(engine.get(id).status).toBe("blocked");
    expect(engine.get(id).stages[0].repairs).toBe(2);
    engine.control(id, "resume", { guidance: "Usá el recibo nuevo" });
    expect(queue.at(-1)?.prompt).toContain("Usá el recibo nuevo");
    await reply(pass);
    await reply(pass);
    await reply(pass);
    expect(engine.get(id).status).toBe("done");
  });
  test("no repite una escritura interrumpida ni procesa respuestas tardías", async () => {
    const { engine, queue, reply, restart } = fixture();
    const { id } = engine.create(input);
    engine.control(id, "start");
    engine.control(id, "pause");
    await reply(pass);
    expect(queue.length).toBe(1);
    engine.control(id, "resume");
    const next = restart();
    expect(next.get(id).status).toBe("paused");
    expect(queue.length).toBe(2);
    next.control(id, "resume");
    next.finish(queue[1].thread.id, true, pass);
    expect(next.get(id).runs.at(-1)?.endedAt).toBeUndefined();
  });
  test("rechaza dependencias inválidas, revisores iguales, un éxito vacío y CLI ausente", async () => {
    expect(() => stagesFrom([{ ...one, dependsOn: [1] }])).toThrow();
    const catalogs = createFallbackCatalogMap();
    const team = missionTeam(undefined, catalogs);
    expect(() => missionTeam({ ...team, review: team.execute }, catalogs)).toThrow();
    expect(() => verdictFrom('{"verdict":"pass","summary":"ok"}', "review")).toThrow();
    const { engine, reply } = fixture();
    const { id } = engine.create(input);
    engine.control(id, "start");
    await reply("Falta el proveedor", false);
    expect(engine.get(id).reason).toBe("Falta el proveedor");
    engine.control(id, "resume");
    await reply("ok");
    expect(engine.get(id).status).toBe("blocked");
  });
  test("revisa un hilo existente sin enviar correcciones al ejecutor", async () => {
    const { engine, store, queue, reply } = fixture();
    const source = store.createThread({
      title: "Entrega",
      provider: "codex",
      model: "original",
      effort: "high",
      status: "done",
    });
    store.addThreadChat(source.id, { role: "user", text: "Revisá el informe" });
    store.addThreadChat(source.id, { role: "assistant", text: "Resultado original" });
    const { id } = engine.create({ ...input, sourceThreadId: source.id });
    engine.control(id, "start");
    expect(queue[0].prompt).toContain("Resultado original");
    await reply(pass);
    await reply(changes);
    expect(queue.map((q) => q.run.phase)).toEqual(["review", "validate"]);
    expect(engine.get(id).status).toBe("blocked");
    expect(store.getThread(source.id)?.chat).toHaveLength(2);
  });
  test("vuelve a comprobar presupuesto antes de ejecutar en la cola", () => {
    const { engine, host, queue } = fixture();
    const { id } = engine.create(input);
    engine.control(id, "start");
    host.overBudget = () => true;
    expect(engine.beforeRun(queue[0].thread.id)).toBe(false);
    expect(engine.get(id).reason).toContain("presupuesto");
    expect(() => engine.control(id, "resume")).toThrow();
  });
  test("al quitar todas las etapas vuelve al planificador y espera confirmación", async () => {
    const { engine, queue, reply } = fixture();
    const { id } = engine.create(input);
    engine.control(id, "start", { stages: [] });
    expect(queue[0].run.phase).toBe("plan");
    await reply(JSON.stringify({ stages: [one] }));
    expect(engine.get(id).status).toBe("draft");
    expect(queue.length).toBe(1);
  });
  test("un bloqueo explícito se conserva y no lanza más trabajo", async () => {
    const { engine, queue, reply } = fixture();
    const { id } = engine.create(input);
    engine.control(id, "start");
    await reply(
      JSON.stringify({ verdict: "blocked", summary: "Falta permiso", evidence: "Acceso denegado" }),
    );
    expect(engine.get(id).reason).toBe("Falta permiso");
    expect(queue.length).toBe(1);
    engine.control(id, "cancel");
    expect(() => engine.control(id, "resume")).toThrow();
  });
  test("pide el modo de sandbox adecuado a Codex", () => {
    const model = missionTeam(undefined, createFallbackCatalogMap()).execute;
    for (const readOnly of [true, false]) {
      const prompt = "datos & pruebas\n".repeat(800);
      const cmd = buildProviderCommand({ ...model, mission: true, readOnly, prompt });
      expect(cmd.args).toContain(readOnly ? "read-only" : "workspace-write");
      expect(cmd.args).not.toContain(prompt);
      expect(cmd.stdin).toBe(prompt);
    }
  });
});
