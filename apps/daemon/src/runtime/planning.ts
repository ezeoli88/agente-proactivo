import type { DaySettings, DayPlan, PlanBlock } from "@agente-proactivo/shared";
import type { Store } from "../db";

export const dateKey = (date: Date) =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const defaults: DaySettings = {
  start: "09:00",
  end: "18:00",
  taskMinutes: 30,
  goalMinutes: 45,
  breakMinutes: 5,
  durations: {},
};
type Window = { from: number; to: number };
const clock = (minute: number) =>
  [Math.floor(minute / 60), minute % 60].map((n) => String(n).padStart(2, "0")).join(":");
const minutes = (stamp: string) => Number(stamp.slice(0, 2)) * 60 + Number(stamp.slice(3));
const validTime = (s: unknown) => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const validMinutes = (n: number) => Number.isInteger(n) && n >= 5 && n <= 480;

export function preference<T>(store: Store, key: string, fallback: T): T {
  const row = store.db.query("SELECT data FROM planning_preferences WHERE key=?").get(key) as {
    data: string;
  } | null;
  return row ? JSON.parse(row.data) : fallback;
}
export function savePreference(store: Store, key: string, value: unknown) {
  store.db
    .query("INSERT OR REPLACE INTO planning_preferences(key,data) VALUES(?,?)")
    .run(key, JSON.stringify(value));
}

export function planDay(
  store: Store,
  offset: number,
  now = new Date(),
  update?: {
    settings?: DaySettings;
    skip?: string;
    restore?: string;
    day?: string;
  },
): DayPlan {
  if (offset !== 0 && offset !== 1) throw new Error("Elegí hoy o mañana.");
  const day = new Date(now);
  day.setDate(day.getDate() + offset);
  day.setHours(0, 0, 0, 0);
  const key = dateKey(day);
  const tomorrow = new Date(day);
  tomorrow.setDate(day.getDate() + 1);
  const toMinute = (date: Date) =>
    date < day ? 0 : date >= tomorrow ? 1440 : date.getHours() * 60 + date.getMinutes();
  const tasks = store
    .listTasks()
    .filter(
      (t) =>
        t.status === "open" ||
        (t.status === "snoozed" && t.dueAt && Date.parse(t.dueAt) < +tomorrow),
    );
  const goals = store.listGoals().filter((g) => g.status === "active");
  const live = new Set([...tasks, ...goals].map((t) => t.id));
  const row = store.db.query("SELECT data FROM daily_plans WHERE day=?").get(key) as {
    data: string;
  } | null;
  const skipped = new Set<string>(row ? JSON.parse(row.data) : []);
  let settings = preference(store, "day", defaults);
  if (update) {
    const previousDurations = settings.durations;
    if (update.day !== key) throw new Error("El día cambió. Actualizá el plan.");
    if (update.settings) {
      const { start, end, taskMinutes, goalMinutes, breakMinutes, durations } = update.settings;
      if (
        !validTime(start) ||
        !validTime(end) ||
        start >= end ||
        !validMinutes(taskMinutes) ||
        !validMinutes(goalMinutes) ||
        !Number.isInteger(breakMinutes) ||
        breakMinutes < 0 ||
        breakMinutes > 60 ||
        !durations ||
        typeof durations !== "object" ||
        Array.isArray(durations) ||
        Object.values(durations).some((n) => !validMinutes(n))
      )
        throw new Error(
          "Revisá tu horario, duraciones de 5 a 480 minutos y pausas de hasta una hora.",
        );
      settings = {
        start,
        end,
        taskMinutes,
        goalMinutes,
        breakMinutes,
        durations: Object.fromEntries(Object.entries(durations).filter(([id]) => live.has(id))),
      };
    }
    if (update.skip) {
      if (!live.has(update.skip)) throw new Error("Este pendiente ya no está disponible.");
      skipped.add(update.skip);
    }
    if (update.restore) skipped.delete(update.restore);
    if (update.settings) {
      savePreference(store, "day", settings);
      if (!store.getConfig().paused)
        store.preferences.observeDurations(tasks, previousDurations, settings.durations);
    }
    if (update.skip || update.restore) {
      store.db
        .query("INSERT OR REPLACE INTO daily_plans(day,data) VALUES(?,?)")
        .run(key, JSON.stringify([...skipped]));
      store.db.query("DELETE FROM daily_plans WHERE day<?").run(dateKey(now));
    }
  }
  const start = minutes(settings.start),
    end = minutes(settings.end);
  const current =
    offset === 0 ? Math.ceil((toMinute(now) + (now.getSeconds() ? 1 / 60 : 0)) / 5) * 5 : 0;
  const cursor = Math.min(end, Math.max(current, start));
  const plan: DayPlan = {
    date: key,
    zone: localZone(),
    settings,
    syncedAt: null,
    blocks: [],
    overflow: [],
    skipped: [],
    allDay: [],
    freeMinutes: 0,
    focusMinutes: 0,
    meetingMinutes: 0,
  };
  const calendar = store.getPersonalContextSnapshot().calendar;
  plan.syncedAt = calendar.syncedAt;
  const busy: Window[] = [];
  for (const event of calendar.events) {
    if (
      event.allDay &&
      /^\d{4}-\d{2}-\d{2}$/.test(event.start) &&
      /^\d{4}-\d{2}-\d{2}$/.test(event.end)
    ) {
      if (event.start <= key && key < event.end) plan.allDay.push(event.title);
      continue;
    }
    const a = new Date(event.start),
      b = new Date(event.end);
    if (!(a < tomorrow && b > day && a < b)) continue;
    if (event.allDay) {
      plan.allDay.push(event.title);
      continue;
    }
    const from = Math.max(cursor, toMinute(a)),
      to = Math.min(end, toMinute(b) + (b.getSeconds() && b < tomorrow ? 1 : 0));
    if (from >= to) continue;
    const conflict = busy.some((w) => w.from < to && w.to > from);
    busy.push({ from, to });
    plan.blocks.push({
      id: event.id,
      kind: "meeting",
      title: event.title,
      minutes: to - from,
      start: clock(from),
      end: clock(to),
      note: conflict ? "Reuniones superpuestas" : a < now ? "En curso" : "Calendar",
    });
  }
  // Union of overlapping busy intervals. Every free interval can be used at most once.
  const slots: Window[] = [];
  let at = cursor;
  for (const interval of busy.sort((a, b) => a.from - b.from)) {
    if (at < interval.from) slots.push({ from: at, to: interval.from });
    at = Math.max(at, interval.to);
  }
  if (at < end) slots.push({ from: at, to: end });
  const available = () => slots.reduce((sum, s) => sum + s.to - s.from, 0);
  plan.meetingMinutes = end - cursor - available();
  const work: { block: PlanBlock; rank: number; due: number; earliest: number }[] = [];
  const preferredMinutes = store.preferences.durations();
  for (const t of tasks) {
    const due = t.dueAt ? Date.parse(t.dueAt) : Infinity;
    const overdue = due < +now,
      today = due < +tomorrow;
    const urgent = t.priority === "high";
    const note =
      t.status === "snoozed"
        ? "Pospuesta"
        : overdue
          ? "Vencida"
          : today
            ? "Vence " + clock(toMinute(new Date(due)))
            : urgent
              ? "Prioridad alta"
              : t.priority === "low"
                ? "Prioridad baja"
                : "Pendiente";
    work.push({
      block: {
        id: t.id,
        title: t.title,
        kind: "task",
        note,
        minutes: settings.durations[t.id] ?? preferredMinutes.get(t.domain) ?? settings.taskMinutes,
      },
      rank: overdue ? 0 : today ? 1 : urgent ? 2 : t.priority === "low" ? 6 : 4,
      due,
      earliest: t.status === "snoozed" ? toMinute(new Date(due)) : cursor,
    });
  }
  for (const g of goals) {
    const due = g.nextCheckAt ? Date.parse(g.nextCheckAt) : Infinity;
    work.push({
      block: {
        id: g.id,
        title: g.title,
        kind: "goal",
        minutes: settings.durations[g.id] ?? settings.goalMinutes,
        note: due < +tomorrow ? "Revisión pendiente" : "Objetivo activo",
      },
      rank: due < +tomorrow ? 3 : 5,
      due,
      earliest: cursor,
    });
  }
  for (const { block, earliest, due } of work.sort(
    (a, b) => a.rank - b.rank || a.due - b.due || a.block.id.localeCompare(b.block.id),
  )) {
    if (skipped.has(block.id)) {
      plan.skipped.push(block);
      continue;
    }
    const i = slots.findIndex((s) => Math.max(s.from, earliest) + block.minutes <= s.to);
    if (i === -1) {
      plan.overflow.push(block);
      continue;
    }
    const slot = slots[i],
      from = Math.max(slot.from, earliest),
      to = from + block.minutes;
    if (from > slot.from) slots.splice(i, 0, { from: slot.from, to: from });
    slot.from = Math.min(to + settings.breakMinutes, slot.to);
    block.start = clock(from);
    block.end = clock(to);
    if (
      block.kind === "task" &&
      due >= +now &&
      due < +tomorrow &&
      to > toMinute(new Date(due)) &&
      block.note !== "Pospuesta"
    )
      block.note += " · fuera de plazo";
    plan.blocks.push(block);
    plan.focusMinutes += block.minutes;
  }
  plan.blocks.sort((a, b) => a.start!.localeCompare(b.start!));
  plan.freeMinutes = available();
  return plan;
}
