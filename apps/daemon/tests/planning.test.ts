import { test, expect, afterEach } from "bun:test";
import { createFallbackCatalogMap } from "@agente-proactivo/shared";
import { Store } from "../src/db";
import { planDay, dateKey } from "../src/runtime/planning";
import { report, routeModel, performanceSettings } from "../src/runtime/performance";

const stores: Store[] = [];
const db = () => {
  const s = new Store(":memory:");
  stores.push(s);
  return s;
};
afterEach(() => {
  while (stores.length) stores.pop()!.close();
});
const at = (hour: number, minute = 0) => new Date(2026, 11, 31, hour, minute);
const iso = (hour: number, minute = 0) => at(hour, minute).toISOString();
test("el plan reserva reuniones superpuestas una sola vez y respeta vencimientos y pausas", () => {
  const store = db();
  const one = store.createTask({ title: "Pagar", dueAt: iso(8), source: "user" });
  store.createTask({ title: "Urgente", priority: "high", source: "user" });
  const goal = store.createGoal({ title: "Leer", cadenceMinutes: 0 });
  store.setConnectorSnapshot("calendar", {
    events: [
      { id: "a", title: "Uno", start: iso(9, 30), end: iso(10, 30) },
      { id: "b", title: "Dos", start: iso(10), end: iso(11) },
      { id: "c", title: "Aniversario", start: iso(0), end: iso(24), allDay: true },
    ],
  });
  const plan = planDay(store, 0, at(7));
  expect(plan.blocks[0]).toMatchObject({
    id: one.id,
    start: "09:00",
    end: "09:30",
    note: "Vence 08:00 · fuera de plazo",
  });
  expect(planDay(store, 0, at(8, 30)).blocks[0].note).toBe("Vencida");
  expect(plan.blocks[3].start).toBe("11:00");
  expect(plan.blocks[4]).toMatchObject({ id: goal.id, start: "11:35" });
  expect(plan.meetingMinutes).toBe(90);
  expect(plan.allDay).toEqual(["Aniversario"]);
  expect(plan.focusMinutes).toBe(105);
  expect(plan.freeMinutes).toBe(335);
  expect(planDay(store, 1, at(7)).date).toBe("2027-01-01");
});
test("los cambios de duración y omisiones son reversibles y no modifican el Inbox", () => {
  const store = db();
  const item = store.createTask({ title: "Inbox", source: "user" });
  const plan = planDay(store, 0, at(17, 26));
  const day = plan.date;
  expect(plan.blocks[0].start).toBe("17:30");
  const settings = { ...plan.settings, durations: { [item.id]: 50 } };
  const changed = planDay(store, 0, at(17, 26), { day, settings });
  expect(changed.overflow).toHaveLength(1);
  expect(planDay(store, 0, at(17, 26), { day, skip: item.id }).skipped).toHaveLength(1);
  expect(planDay(store, 1, at(17, 26)).blocks[0].minutes).toBe(50);
  expect(planDay(store, 0, at(17, 26), { day, restore: item.id }).skipped).toHaveLength(0);
  expect(store.getTask(item.id)).toEqual(item);
  expect(() =>
    planDay(store, 0, at(11), { day, settings: { ...settings, start: "22:00" } }),
  ).toThrow();
  expect(() => planDay(store, 0, at(11), { day: "otro", settings })).toThrow();
  expect(() => planDay(store, 2)).toThrow();
});
test("el plan respeta el inicio de los pendientes pospuestos y excluye los completados", () => {
  const store = db();
  for (const hour of [13, 36]) {
    const item = store.createTask({ title: "Volver " + hour, source: "user", dueAt: iso(hour) });
    store.updateTask(item.id, { status: "snoozed" });
  }
  const done = store.createTask({ title: "Hecho", source: "user" });
  store.updateTask(done.id, { status: "done" });
  const plan = planDay(store, 0, at(9));
  expect(plan.blocks).toHaveLength(1);
  expect(plan.blocks[0].start).toBe("13:00");
  expect(planDay(store, 0, at(20)).blocks).toEqual([]);
});

function trace(s: Store, model: string, price: number | null, ok = true) {
  const r = s.createTrace({ kind: "thread", trigger: "user", provider: "claude", model });
  s.finishTrace(r.id, {
    status: ok ? "ok" : "error",
    durationMs: 2000,
    costUsd: price,
    inputTokens: 20,
    outputTokens: 10,
  });
  return r.id;
}
test("estadísticas con más de 50 trazas, costes parciales, simulaciones y límites de fecha local", () => {
  const s = db();
  const day = new Date();
  const old = new Date(day);
  old.setDate(old.getDate() - 8);
  const id = trace(s, "opus", 150);
  s.db.query("UPDATE run_traces SET created_at=? WHERE id=?").run(old.toISOString(), id);
  for (let n = 0; n < 54; n++) trace(s, "opus", n % 2 === 0 ? 1 : null, n % 2 === 0);
  s.traceDemo = true;
  trace(s, "demo", 10);
  const task = s.createTask({ title: "Informe", source: "user" });
  s.updateTask(task.id, { status: "done" });
  const stats = report(s, 7);
  expect(stats.tasks).toBe(1);
  expect(stats.models).toHaveLength(1);
  expect(stats.models[0]).toMatchObject({
    usd: 27,
    priced: 27,
    success: 27,
    failed: 27,
    tokens: 1620,
    ms: 108000,
  });
  expect(stats.daily).toHaveLength(7);
  expect(stats.daily.at(-1)).toMatchObject({ date: dateKey(day), usd: 27 });
  expect(report(s, 30).models[0].usd).toBe(177);
  expect(() => report(s, 28)).toThrow();
  expect(() => performanceSettings(s, { adaptive: true, savedMinutesPerMission: -10 })).toThrow();
});

test("la selección adaptativa respeta proveedor, muestras, presupuesto y complejidad", () => {
  const s = db(),
    catalogs = createFallbackCatalogMap();
  const base = { provider: "claude" as const, model: "opus", effort: "high" as const };
  const choose = (text: string) => routeModel(s, catalogs, base, { text });
  expect(choose("Resumir").chosen.model).toBe("opus");
  for (let i = 0; i < 10; i++) {
    trace(s, "opus", 1);
    trace(s, "haiku", 0.01, i !== 0 && i !== 1);
    trace(s, "fuera-del-catalogo", 0);
  }
  expect(choose("Resumir").chosen).toMatchObject({
    model: "haiku",
    provider: "claude",
    effort: "low",
  });
  expect(choose("Migración de backend").chosen.model).toBe("opus");
  s.updateConfig({ dailyBudgetUsd: 11 });
  expect(choose("Migración de backend").chosen.model).toBe("haiku");
  expect(choose("Migración de backend").info.reason).toContain("presupuesto");
});
