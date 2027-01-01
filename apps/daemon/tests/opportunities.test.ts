import { test, expect, afterEach } from "bun:test";
import { Store } from "../src/db";
import { EventHub } from "../src/events";
import { Proactivity } from "../src/runtime/proactivity";
const stores: Store[] = [];
afterEach(() => {
  while (stores.length) stores.pop()!.close();
});
function fixture() {
  const store = new Store(":memory:");
  stores.push(store);
  const engine = new Proactivity(store, new EventHub());
  const now = new Date();
  const add = (
    title: string,
    days: number,
    source: "agent" | "user" | "gmail" = "user",
    sourceRef?: string,
  ) => {
    const t = store.createTask({
      title,
      source,
      sourceRef,
      notes: "De: Equipo <info@example.org>\nTexto",
    });
    const when = new Date(now);
    when.setDate(when.getDate() - days);
    store.db
      .query("UPDATE personal_tasks SET created_at=? WHERE id=?")
      .run(when.toISOString(), t.id);
  };
  return { store, engine, add, now, ideas: engine.opportunities };
}
test("propone la tarea semanal y crea un único horario en pausa", () => {
  const { store, add, now, ideas } = fixture();
  add("Revisar el informe", 1);
  add("REVISAR EL INFORME hoy", 8);
  add("Revisar el informe", 15);
  ideas.scan(now);
  const item = ideas.list(now)[0];
  expect(item.dates.length).toBe(3);
  expect(item.proposal.kind).toBe("inbox");
  expect(store.listSchedules().length).toBe(0);
  const { draftId } = ideas.decide(item.id, "draft");
  const schedule = store.getSchedule(draftId!);
  expect(schedule?.enabled).toBe(false);
  expect(schedule?.action).toBe("inbox_task");
  expect(schedule?.cronExpr?.split(" ").at(-1)).toBe(String(new Date(item.dates[0]).getDay()));
  expect(() => ideas.decide(item.id, "draft")).toThrow();
  ideas.scan(now, true);
  expect(ideas.list(now)).toEqual([]);
});
test("excluye automatizaciones, repeticiones del mismo día y datos antiguos", () => {
  const { add, now, ideas } = fixture();
  for (const n of [1, 1, 2, 47]) add("Pagar alquiler", n);
  for (const n of [3, 4, 5]) add("Pagar alquiler", n, "agent", "rule:" + n);
  ideas.scan(now);
  expect(ideas.list(now)).toHaveLength(0);
  add("Pagar alquiler", 3, "agent", "chat-task:explicit");
  ideas.scan(now, true);
  expect(ideas.list(now)).toHaveLength(1);
});
test("deduplica fallos por revisión, respeta pausa y recuerda el descarte", () => {
  const { store, now, ideas } = fixture();
  for (const key of ["a", "a", "b"]) ideas.recordFailure("demo/repo", key, now);
  expect(ideas.list()).toHaveLength(0);
  store.updateConfig({ paused: true });
  ideas.recordFailure("demo/repo", "c", now);
  store.updateConfig({ paused: false });
  ideas.scan(now, true);
  expect(ideas.list()).toHaveLength(0);
  ideas.recordFailure("demo/repo", "d", now);
  const op = ideas.list()[0];
  expect(op.proposal.kind).toBe("rule");
  ideas.decide(op.id, "dismiss");
  const again = new Proactivity(store, new EventHub()).opportunities;
  again.recordFailure("demo/repo", "e", now);
  expect(again.list()).toHaveLength(0);
});
test("un patrón de Gmail crea una regla probada por el usuario, sin activarla", () => {
  const { add, engine, now, ideas, store } = fixture();
  for (const n of [1, 2, 3]) add("Correo " + n, n, "gmail", "gmail:" + n);
  ideas.scan(now);
  const { draftId } = ideas.decide(ideas.list()[0].id, "draft");
  const rule = engine.snapshot().rules.find((r) => r.id === draftId)!;
  expect(rule.contains).toBe("info@example.org");
  expect(rule.enabled).toBe(false);
  const next = {
    trigger: "gmail.received" as const,
    key: "4",
    title: "Nueva orden",
    detail: "info@example.org",
    sender: "info@example.org",
  };
  engine.dispatch(next);
  expect(store.listTasks()).toHaveLength(3);
  engine.saveRule(rule, true, rule.id);
  engine.dispatch({ ...next, key: "5", sender: "otro@example.org" });
  expect(store.listTasks()).toHaveLength(3);
  engine.dispatch(next);
  expect(store.listTasks()).toHaveLength(4);
});
