import {
  getProviderCatalog,
  normalizeEffortForModel,
  type ActivityReport,
  type ModelStats,
  type MissionModel,
  type ModelCatalogMap,
  type PerformanceSettings,
  type RouteInfo,
  type Mission,
} from "@agente-proactivo/shared";
import type { Store } from "../db";
import { dateKey, localZone, preference, savePreference } from "./planning";

export function performanceSettings(store: Store, input?: PerformanceSettings) {
  if (input !== undefined) {
    if (
      !input ||
      typeof input.adaptive !== "boolean" ||
      !Number.isInteger(input.savedMinutesPerMission) ||
      input.savedMinutesPerMission < 0 ||
      input.savedMinutesPerMission > 1440
    )
      throw new Error("Elegí entre 0 y 1440 minutos por misión.");
    savePreference(store, "performance", {
      adaptive: input.adaptive,
      savedMinutesPerMission: input.savedMinutesPerMission,
    });
  }
  return preference<PerformanceSettings>(store, "performance", {
    adaptive: false,
    savedMinutesPerMission: 0,
  });
}
function period(now: Date, days: number) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - days + 1);
  return { from: start.toISOString(), until: now.toISOString() };
}
function samples(store: Store, from: string, until: string, threadsOnly = false) {
  return store.db
    .query(
      `SELECT provider,model,SUM(status='ok') success,SUM(status='error') failed,
    SUM(status IN ('cancelled','interrupted')) stopped,COUNT(cost_usd) priced,
    COALESCE(SUM(cost_usd),0) usd,SUM(duration_ms) ms,
    SUM(COALESCE(input_tokens,0)+COALESCE(output_tokens,0)) tokens FROM run_traces
    WHERE created_at BETWEEN ? AND ? AND simulated=0 AND status!='running' AND provider IS NOT NULL AND model IS NOT NULL
    ${threadsOnly ? "AND kind='thread' AND status IN ('ok','error')" : ""}
    GROUP BY provider,model ORDER BY usd DESC,success DESC,model`,
    )
    .all(from, until) as ModelStats[];
}

export function report(store: Store, days: number, now = new Date()): ActivityReport {
  if (![1, 7, 30].includes(days)) throw new Error("Período inválido.");
  const { from, until } = period(now, days);
  const settings = performanceSettings(store);
  const count = (query: string) => (store.db.query(query).get(from, until) as { n: number }).n;
  const models = samples(store, from, until);
  const daily: ActivityReport["daily"] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(now);
    date.setDate(date.getDate() - i);
    daily.push({ date: dateKey(date), success: 0, failed: 0, usd: 0 });
  }
  const byDate = new Map(daily.map((row) => [row.date, row]));
  const activity = store.db
    .query(
      `SELECT created_at,status,cost_usd FROM run_traces
   WHERE created_at BETWEEN ? AND ? AND simulated=0 AND status!='running' AND provider IS NOT NULL AND model IS NOT NULL`,
    )
    .all(from, until) as { created_at: string; status: string; cost_usd: number | null }[];
  for (const r of activity) {
    const day = byDate.get(dateKey(new Date(r.created_at)));
    if (!day) continue;
    if (r.status === "ok") day.success++;
    if (r.status === "error") day.failed++;
    day.usd += r.cost_usd ?? 0;
  }
  const inside = (stamp?: string) => !!stamp && stamp >= from && stamp <= until;
  let missions = 0,
    verified = 0,
    published = 0,
    repairs = 0;
  const groups = new Set<string>();
  const rows = store.db.query("SELECT data FROM missions WHERE updated_at>=?").all(from) as {
    data: string;
  }[];
  for (const row of rows) {
    const m: Mission = JSON.parse(row.data);
    if (m.simulated) continue;
    const completed = m.completedAt ?? m.delivery?.report.finishedAt ?? m.runs.at(-1)?.endedAt;
    if (m.status === "done" && inside(completed)) {
      if (!m.sequence) missions++;
      else if (m.sequence.index === m.sequence.items.length - 1) groups.add(m.sequence.id);
    }
    if (m.status === "done" && m.delivery?.report.tree && inside(m.delivery.report.finishedAt))
      verified++;
    if (m.delivery?.status === "published" && inside(m.updatedAt)) published++;
    repairs +=
      m.repairHistory?.filter((a) => a.automatic && a.resolved && inside(a.at)).length ?? 0;
  }
  missions += groups.size;
  return {
    days,
    from,
    until,
    zone: localZone(),
    models,
    missions,
    verified,
    published,
    repairs,
    automations: count(
      "SELECT COUNT(*) n FROM automation_runs WHERE status='ok' AND at BETWEEN ? AND ?",
    ),
    tasks: count(
      "SELECT COUNT(*) n FROM personal_tasks WHERE status='done' AND completed_at BETWEEN ? AND ?",
    ),
    dailyLimit: store.getConfig().dailyBudgetUsd,
    todayCost: store.getTodayCostUsd(),
    daily,
    settings,
    estimatedMinutes: settings.savedMinutesPerMission * missions,
  };
}

export function routeModel(
  store: Store,
  catalogs: ModelCatalogMap,
  base: MissionModel,
  input: { text: string; stages?: number; repair?: boolean; sequence?: boolean },
  now = new Date(),
): { chosen: MissionModel; info: RouteInfo } {
  const { from, until } = period(now, 30);
  const records = samples(store, from, until, true).filter((s) => s.provider === base.provider);
  const complexity =
    input.sequence ||
    input.repair ||
    (input.stages ?? 1) > 3 ||
    input.text.length > 750 ||
    /\b(migraci[oó]n|refactor|arquitectura|concurrencia|integraci[oó]n|multi.?repo)\b/i.test(
      input.text,
    )
      ? "alta"
      : input.text.length < 240 && (input.stages ?? 1) <= 1
        ? "simple"
        : "media";
  const catalog = getProviderCatalog(base.provider, catalogs);
  const budget = store.getConfig().dailyBudgetUsd;
  const remaining = budget > 0 ? Math.max(0, budget - store.getTodayCostUsd()) : Infinity;
  const tight = budget > 0 && remaining <= budget * 0.2;
  const available = records.filter(
    (r) =>
      r.success > 0 && r.success + r.failed >= 3 && catalog.models.some((m) => m.id === r.model),
  );
  const priced = available.filter((r) => r.priced >= 2);
  const average = (s: ModelStats) => s.usd / s.priced;
  const max = Math.max(0.001, ...priced.map(average));
  const weight = tight ? 0.6 : complexity === "simple" ? 0.4 : complexity === "alta" ? 0.08 : 0.22;
  function score(s: ModelStats) {
    const reliability = (s.success + 1) / (s.success + s.failed + 2);
    // Missing cost is unknown. Do not reward a model for missing telemetry.
    const price = s.priced >= 2 ? average(s) / max : 1;
    const expensive = s.priced >= 2 && average(s) > remaining;
    return (
      reliability -
      (priced.length >= 2 ? weight * price : 0) -
      (expensive ? 1 : 0) +
      (s.model === base.model ? 0.02 : 0)
    );
  }
  const best = available.sort((a, b) => score(b) - score(a))[0];
  const model = best?.model ?? base.model;
  const requested =
    complexity === "alta" ? "high" : complexity === "simple" || tight ? "low" : "medium";
  const effort = normalizeEffortForModel(
    requested,
    catalog.models.find((m) => m.id === model),
  );
  const reason = best
    ? [
        `${best.success}/${best.success + best.failed} ejecuciones correctas en 30 días`,
        best.priced >= 2
          ? `USD ${average(best).toFixed(4)} de media`
          : "coste sin muestra suficiente",
        tight
          ? "presupuesto reducido"
          : complexity === "simple"
            ? "prioridad de coste"
            : "prioridad de fiabilidad",
      ].join(" · ")
    : "Sin tres ejecuciones comparables. Se conserva el modelo elegido y se ajusta el esfuerzo.";
  return {
    chosen: { provider: base.provider, model, effort },
    info: { model, effort, reason, complexity },
  };
}
