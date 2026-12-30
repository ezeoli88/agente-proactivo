import type {
  AgentGoal,
  AgentSchedule,
  PersonalTask,
} from "@agente-proactivo/shared";
import type { Store } from "../db";

function matchCronField(
  field: string,
  value: number,
  min: number,
  max: number,
): boolean {
  const trimmed = field.trim();
  if (trimmed === "*") return true;

  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token) continue;

    if (token.startsWith("*/")) {
      const step = Number.parseInt(token.slice(2), 10);
      if (Number.isInteger(step) && step > 0 && (value - min) % step === 0) {
        return true;
      }
      continue;
    }

    const slashIdx = token.indexOf("/");
    const rangePart = slashIdx === -1 ? token : token.slice(0, slashIdx);
    const step =
      slashIdx === -1 ? 1 : Number.parseInt(token.slice(slashIdx + 1), 10);
    if (!Number.isInteger(step) || step <= 0) continue;

    if (rangePart.includes("-")) {
      const [rawStart, rawEnd] = rangePart.split("-");
      const start = Number.parseInt(rawStart, 10);
      const end = Number.parseInt(rawEnd, 10);
      if (
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= min &&
        end <= max &&
        value >= start &&
        value <= end &&
        (value - start) % step === 0
      ) {
        return true;
      }
      continue;
    }

    const exact = Number.parseInt(rangePart, 10);
    if (Number.isInteger(exact) && exact === value) {
      return true;
    }
  }
  return false;
}

/**
 * Computes the next ISO execution timestamp for a standard 5-field cron expression
 * (`minute hour day-of-month month day-of-week`) in local time.
 */
export function computeNextCronRun(
  expr: string,
  fromDate = new Date(),
): string | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minF, hourF, domF, monF, dowF] = fields;

  const cursor = new Date(fromDate.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  // Search up to 366 days ahead (527,040 minutes)
  const limit = 366 * 24 * 60;
  for (let i = 0; i < limit; i++) {
    const min = cursor.getMinutes();
    const hour = cursor.getHours();
    const dom = cursor.getDate();
    const mon = cursor.getMonth() + 1;
    const dow = cursor.getDay();

    if (
      matchCronField(monF, mon, 1, 12) &&
      matchCronField(domF, dom, 1, 31) &&
      matchCronField(dowF, dow, 0, 6) &&
      matchCronField(hourF, hour, 0, 23) &&
      matchCronField(minF, min, 0, 59)
    ) {
      return cursor.toISOString();
    }
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return null;
}

const RELATIVE_TIME_RE = /^\+(\d+)\s*(s|sec|m|min|h|hr|d|day)s?$/i;

/**
 * Resolves either a relative delay (`+15m`, `+2h`, `+1d`) or an ISO-8601 timestamp.
 */
export function resolveRelativeOrIsoTime(
  spec: string,
  fromDate = new Date(),
): string | null {
  const clean = spec.trim();
  if (!clean) return null;

  const rel = RELATIVE_TIME_RE.exec(clean);
  if (rel) {
    const amount = Number.parseInt(rel[1], 10);
    const unit = rel[2].toLowerCase();
    const msPerUnit =
      unit.startsWith("s")
        ? 1_000
        : unit.startsWith("m")
          ? 60_000
          : unit.startsWith("h")
            ? 3_600_000
            : 86_400_000;
    return new Date(fromDate.getTime() + amount * msPerUnit).toISOString();
  }

  const parsed = Date.parse(clean);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}

export class AgentScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  constructor(
    private readonly store: Store,
    private readonly callbacks: {
      onScheduleDue: (schedule: AgentSchedule) => Promise<void>;
      onGoalDue: (goal: AgentGoal) => Promise<void>;
      onTaskDue?: (task: PersonalTask) => Promise<void>;
      onSchedulesUpdated: () => void;
      onGoalsUpdated: () => void;
    },
  ) {}

  ensureDefaultSchedules(): void {
    const existingDream = this.store.getSchedule("sys_dreaming");
    if (!existingDream) {
      this.store.createSchedule({
        id: "sys_dreaming",
        title: "Dreaming de memoria",
        kind: "cron",
        action: "dreaming",
        prompt: "Consolida señales recientes en memoria Markdown.",
        cronExpr: "0 3,15 * * *",
        nextRunAt: computeNextCronRun("0 3,15 * * *"),
        enabled: true,
        createdBy: "system",
      });
    }

    const existingBriefing = this.store.getSchedule("sys_briefing");
    if (!existingBriefing) {
      this.store.createSchedule({
        id: "sys_briefing",
        title: "Briefing matutino",
        kind: "cron",
        action: "daily_briefing",
        prompt:
          "Genera un briefing matutino conciso con agenda del día, correos importantes, pendientes del Inbox, objetivos activos y estado de PRs.",
        cronExpr: "30 8 * * *",
        nextRunAt: computeNextCronRun("30 8 * * *"),
        enabled: true,
        createdBy: "system",
      });
    }
  }

  start(): void {
    if (this.timer) return;
    this.ensureDefaultSchedules();
    this.timer = setInterval(() => {
      void this.tick();
    }, 20_000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(now = new Date()): Promise<{
    schedulesRun: number;
    goalsRun: number;
    tasksReminded: number;
  }> {
    if (this.ticking) return { schedulesRun: 0, goalsRun: 0, tasksReminded: 0 };
    if (this.store.getConfig().paused) {
      return { schedulesRun: 0, goalsRun: 0, tasksReminded: 0 };
    }

    this.ticking = true;
    let schedulesRun = 0;
    let goalsRun = 0;
    let tasksReminded = 0;

    try {
      const nowIso = now.toISOString();

      // Zero-cost reminders for Inbox tasks whose dueAt has arrived
      if (this.callbacks.onTaskDue) {
        const dueTasks = this.store.listDueTasksToRemind(nowIso);
        for (const task of dueTasks) {
          if (this.store.getConfig().paused) break;
          this.store.markTaskReminded(task.id, nowIso);
          await this.callbacks.onTaskDue(task);
          tasksReminded++;
        }
      }

      const dueSchedules = this.store.listDueSchedules(nowIso);
      for (const sch of dueSchedules) {
        if (this.store.getConfig().paused) break;

        // Advance nextRunAt BEFORE running so a slow job cannot double-fire
        const nextRunAt =
          sch.kind === "cron" && sch.cronExpr
            ? computeNextCronRun(sch.cronExpr, now)
            : null;
        this.store.updateSchedule(sch.id, {
          nextRunAt,
          enabled: sch.kind === "once" ? false : sch.enabled,
          lastRunAt: nowIso,
        });
        this.callbacks.onSchedulesUpdated();

        try {
          await this.callbacks.onScheduleDue(sch);
          this.store.updateSchedule(sch.id, { lastStatus: "ok" });
        } catch {
          this.store.updateSchedule(sch.id, { lastStatus: "error" });
        }
        this.callbacks.onSchedulesUpdated();
        schedulesRun++;
      }

      const dueGoals = this.store.listDueGoals(nowIso);
      for (const goal of dueGoals) {
        if (this.store.getConfig().paused) break;

        const nextCheckAt =
          goal.cadenceMinutes > 0
            ? new Date(now.getTime() + goal.cadenceMinutes * 60_000).toISOString()
            : null;
        this.store.updateGoal(goal.id, {
          lastCheckedAt: nowIso,
          nextCheckAt,
        });
        this.callbacks.onGoalsUpdated();

        await this.callbacks.onGoalDue(goal);
        goalsRun++;
      }
    } finally {
      this.ticking = false;
    }

    return { schedulesRun, goalsRun, tasksReminded };
  }

  async runScheduleNow(id: string): Promise<AgentSchedule | null> {
    const sch = this.store.getSchedule(id);
    if (!sch) return null;

    const now = new Date();
    const nextRunAt =
      sch.kind === "cron" && sch.cronExpr
        ? computeNextCronRun(sch.cronExpr, now)
        : null;
    this.store.updateSchedule(sch.id, {
      lastRunAt: now.toISOString(),
      nextRunAt: sch.enabled ? nextRunAt : sch.nextRunAt,
    });
    this.callbacks.onSchedulesUpdated();

    try {
      await this.callbacks.onScheduleDue(sch);
      const updated = this.store.updateSchedule(sch.id, { lastStatus: "ok" });
      this.callbacks.onSchedulesUpdated();
      return updated;
    } catch {
      const updated = this.store.updateSchedule(sch.id, { lastStatus: "error" });
      this.callbacks.onSchedulesUpdated();
      return updated;
    }
  }
}
