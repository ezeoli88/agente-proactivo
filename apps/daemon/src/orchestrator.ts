import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import {
  getEffectiveThreadModelConfig,
  isProviderId,
  type AgentGoal,
  type AgentSchedule,
  type AgentThread,
  type BotConfig,
  type BotMood,
  type EffortLevel,
  type GoalStatus,
  type MemoryFileName,
  type MobileInstallCard,
  type OrchestratorActionResult,
  type OrchestratorMessage,
  type ProviderId,
  type QueuedMessageItem,
  type RemoteAccessInfo,
  type RuntimeState,
  type SphereFinish,
  type SurfaceId,
  type TraceKind,
  type TraceTrigger,
  type WatchedTarget,
} from "@agente-proactivo/shared";
import {
  buildRemoteAccessInfo,
  type DaemonRuntimeConfig,
} from "./config";
import type { Store } from "./db";
import type { EventHub } from "./events";
import type { GitHubIdentityService } from "./github/identity";
import type { DetectedPrChange } from "./github/poller";
import type { DreamingEngine } from "./memory/dreaming";
import { isMemoryFileName, type MemoryStore } from "./memory/store";
import type { ModelRegistry } from "./runner/models";
import { runProviderTurn } from "./runner/providers";
import { runCommand } from "./runner/spawn";
import { createIsolatedWorktree } from "./runner/worktree";
import {
  computeNextCronRun,
  resolveRelativeOrIsoTime,
} from "./runtime/scheduler";

export const ORCHESTRATOR_HARNESS_VERSION = "v2-full-harness";

/**
 * Only explicitly allowlisted write commands may be executed when the user
 * clicks "Permitir" on an approval-gated thread.
 */
const ALLOWED_APPROVAL_PREFIXES = [
  "gh pr merge ",
  "gh pr comment ",
  "gh pr review ",
  "gh run rerun ",
];

export function isAllowedApprovalCommand(cmd: string): boolean {
  const normalized = cmd.trim();
  if (/[;&|`$<>]/.test(normalized)) return false;
  return ALLOWED_APPROVAL_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix),
  );
}

export interface SpawnThreadDirective {
  title: string;
  prompt: string;
  repo: string | null;
  prNumber: number | null;
  goalId: string | null;
  readOnly: boolean;
}

export interface ScheduleDirective {
  title: string;
  prompt: string;
  cronExpr: string | null;
  runAt: string | null;
  goalId: string | null;
}

export interface GoalCreateDirective {
  title: string;
  description: string;
  successCriteria: string;
  repo: string | null;
  cadenceMinutes: number;
}

export interface GoalUpdateDirective {
  id: string;
  status?: GoalStatus;
  progressNote?: string;
}

export interface AppActionDirective {
  action: string;
  payload: Record<string, unknown>;
}

export interface ParsedOrchestratorDirectives {
  replyText: string;
  spawnRequests: SpawnThreadDirective[];
  scheduleRequests: ScheduleDirective[];
  goalCreates: GoalCreateDirective[];
  goalUpdates: GoalUpdateDirective[];
  appActions: AppActionDirective[];
}

const SPAWN_THREAD_RE = /<spawn_thread>\s*([\s\S]*?)\s*<\/spawn_thread>/gi;
const SCHEDULE_RE = /<schedule>\s*([\s\S]*?)\s*<\/schedule>/gi;
const GOAL_CREATE_RE = /<goal_create>\s*([\s\S]*?)\s*<\/goal_create>/gi;
const GOAL_UPDATE_RE = /<goal_update>\s*([\s\S]*?)\s*<\/goal_update>/gi;
const APP_ACTION_RE = /<app_action>\s*([\s\S]*?)\s*<\/app_action>/gi;
const ALIAS_ACTION_RE =
  /<(memory_write|watch_add|watch_all_repos|watch_remove|github_scan|config_update|mobile_setup|show_mobile_qr|build_android)>\s*([\s\S]*?)\s*<\/\1>/gi;
const PARTIAL_DIRECTIVE_TAIL_RE =
  /<(?:app_action|spawn_thread|schedule|goal_create|goal_update|memory_write|watch_add|watch_all_repos|watch_remove|github_scan|config_update|mobile_setup|show_mobile_qr|build_android)[\s\S]*$/i;
const PARTIAL_OPENING_TAG_RE = /<[a-z_]{0,18}$/i;

function parseJsonPayload(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!cleaned) return {};
  try {
    const parsed = JSON.parse(cleaned) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Strips any completed or in-progress directive tag from streamed chunks so XML
 * directives never flicker on screen while the orchestrator is streaming.
 */
export function sanitizeStreamingOrchestratorText(text: string): string {
  return text
    .replace(SPAWN_THREAD_RE, "")
    .replace(SCHEDULE_RE, "")
    .replace(GOAL_CREATE_RE, "")
    .replace(GOAL_UPDATE_RE, "")
    .replace(APP_ACTION_RE, "")
    .replace(ALIAS_ACTION_RE, "")
    .replace(PARTIAL_DIRECTIVE_TAIL_RE, "")
    .replace(PARTIAL_OPENING_TAG_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}

/**
 * Extracts structured `<app_action>`, `<spawn_thread>`, `<schedule>`,
 * `<goal_create>`, and `<goal_update>` directives emitted by the main
 * orchestrator agent and strips them cleanly from the user-visible Markdown reply.
 */
export function parseOrchestratorDirectives(
  rawText: string,
): ParsedOrchestratorDirectives {
  const spawnRequests: SpawnThreadDirective[] = [];
  const scheduleRequests: ScheduleDirective[] = [];
  const goalCreates: GoalCreateDirective[] = [];
  const goalUpdates: GoalUpdateDirective[] = [];
  const appActions: AppActionDirective[] = [];

  let stripped = rawText.replace(SPAWN_THREAD_RE, (_m, inner: string) => {
    const obj = parseJsonPayload(inner);
    if (!obj) return "";
    const prompt = typeof obj.prompt === "string" ? obj.prompt.trim() : "";
    if (!prompt) return "";
    const rawTitle =
      typeof obj.title === "string" && obj.title.trim()
        ? obj.title.trim()
        : prompt;
    const title =
      rawTitle.length > 42 ? `${rawTitle.slice(0, 41).trim()}…` : rawTitle;
    const repo =
      typeof obj.repo === "string" && obj.repo.trim()
        ? obj.repo.trim()
        : null;
    const prNumber =
      typeof obj.prNumber === "number" && Number.isInteger(obj.prNumber)
        ? obj.prNumber
        : typeof obj.prNumber === "string" && /^\d+$/.test(obj.prNumber.trim())
          ? Number.parseInt(obj.prNumber.trim(), 10)
          : null;
    const goalId =
      typeof obj.goalId === "string" && obj.goalId.trim()
        ? obj.goalId.trim()
        : null;
    const readOnly = typeof obj.readOnly === "boolean" ? obj.readOnly : true;
    spawnRequests.push({ title, prompt, repo, prNumber, goalId, readOnly });
    return "";
  });

  stripped = stripped.replace(SCHEDULE_RE, (_m, inner: string) => {
    const obj = parseJsonPayload(inner);
    if (!obj) return "";
    const prompt = typeof obj.prompt === "string" ? obj.prompt.trim() : "";
    const title =
      typeof obj.title === "string" && obj.title.trim()
        ? obj.title.trim()
        : prompt.slice(0, 40) || "Seguimiento programado";
    const cronExpr =
      typeof obj.cron === "string" && obj.cron.trim()
        ? obj.cron.trim()
        : typeof obj.cronExpr === "string" && obj.cronExpr.trim()
          ? obj.cronExpr.trim()
          : null;
    const runAt =
      typeof obj.runAt === "string" && obj.runAt.trim()
        ? obj.runAt.trim()
        : null;
    const goalId =
      typeof obj.goalId === "string" && obj.goalId.trim()
        ? obj.goalId.trim()
        : null;
    if (!prompt || (!cronExpr && !runAt)) return "";
    scheduleRequests.push({ title, prompt, cronExpr, runAt, goalId });
    return "";
  });

  stripped = stripped.replace(GOAL_CREATE_RE, (_m, inner: string) => {
    const obj = parseJsonPayload(inner);
    if (!obj) return "";
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (!title) return "";
    goalCreates.push({
      title,
      description:
        typeof obj.description === "string" ? obj.description.trim() : "",
      successCriteria:
        typeof obj.successCriteria === "string"
          ? obj.successCriteria.trim()
          : "",
      repo:
        typeof obj.repo === "string" && obj.repo.trim()
          ? obj.repo.trim()
          : null,
      cadenceMinutes:
        typeof obj.cadenceMinutes === "number" && obj.cadenceMinutes >= 0
          ? Math.round(obj.cadenceMinutes)
          : 1440,
    });
    return "";
  });

  stripped = stripped.replace(GOAL_UPDATE_RE, (_m, inner: string) => {
    const obj = parseJsonPayload(inner);
    if (!obj) return "";
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    if (!id) return "";
    const status =
      obj.status === "active" ||
      obj.status === "paused" ||
      obj.status === "completed"
        ? obj.status
        : undefined;
    const progressNote =
      typeof obj.progressNote === "string"
        ? obj.progressNote.trim()
        : undefined;
    goalUpdates.push({ id, status, progressNote });
    return "";
  });

  stripped = stripped.replace(APP_ACTION_RE, (_m, inner: string) => {
    const obj = parseJsonPayload(inner);
    if (!obj) return "";
    const action =
      typeof obj.action === "string"
        ? obj.action.trim()
        : typeof obj.type === "string"
          ? obj.type.trim()
          : "";
    if (!action) return "";
    appActions.push({ action, payload: obj });
    return "";
  });

  stripped = stripped.replace(
    ALIAS_ACTION_RE,
    (_m, tagName: string, inner: string) => {
      const obj = parseJsonPayload(inner) ?? {};
      appActions.push({ action: tagName.toLowerCase(), payload: obj });
      return "";
    },
  );

  const replyText = stripped.replace(/\n{3,}/g, "\n\n").trim();
  const hasAction =
    spawnRequests.length > 0 ||
    scheduleRequests.length > 0 ||
    goalCreates.length > 0 ||
    goalUpdates.length > 0 ||
    appActions.length > 0;

  return {
    replyText:
      replyText ||
      (hasAction
        ? "Listo, ejecuté la acción solicitada."
        : rawText.trim()),
    spawnRequests,
    scheduleRequests,
    goalCreates,
    goalUpdates,
    appActions,
  };
}

function buildOrchestratorSystemPrompt(botName: string): string {
  return [
    `Eres ${botName}, un agente persistente, autónomo y proactivo que opera sobre esta app mediante su harness de acciones.`,
    "Responde siempre en español natural, directo y conciso en Markdown limpio.",
    "",
    "Principios clave del harness:",
    "1. HAZLO TÚ, NO SE LO PIDAS AL USUARIO: Tienes acciones reales (<app_action>) para operar toda la app (vigilar repos, guardar en tu memoria Markdown, activar Tailscale, mostrar el QR para instalar la app Android, compilar el APK, cambiar ajustes, pausar/reanudar, lanzar scans, manejar objetivos y schedules). Nunca le digas al usuario que configure algo a mano si tú puedes ejecutarlo con <app_action>.",
    "2. USA EL CONTEXTO AUTO-DESCUBIERTO: El bloque [Contexto actual] ya incluye tu usuario y repositorios de GitHub sacados automáticamente de `gh`, tus repos vigilados, objetivos, schedules, memoria, estado de Tailscale/APK Android y los últimos resultados de hilos. Nunca pidas el owner de GitHub si ya figura en [Contexto actual].",
    "3. NO lances hilos (<spawn_thread>) para saludos, charla casual, preguntas que ya puedes contestar con [Contexto actual] ni para operaciones de la app que resuelve <app_action>.",
    "4. SOLO lanza un hilo (<spawn_thread>) para tareas técnicas profundas que requieran leer/modificar código, analizar PRs/CI en detalle o correr comandos en un repo.",
    "5. Nunca inventes archivos, ramas ni datos que no estén en [Contexto actual] o en la conversación.",
    "",
    "Acciones disponibles (emite una o varias etiquetas al final de tu respuesta con JSON válido; se ejecutan automáticamente y se ocultan al usuario):",
    '- Vigilar un repo o PR (acepta "repo" sin owner, el harness lo resuelve con gh): <app_action>{"action":"watch_add","spec":"owner/repo o repo o repo#12","localPath":null}</app_action>',
    '- Vigilar TODOS los repos activos de GitHub del usuario: <app_action>{"action":"watch_all_repos","includeArchived":false,"includePrivate":true}</app_action>',
    '- Dejar de vigilar uno o todos los repos: <app_action>{"action":"watch_remove","spec":"owner/repo o repo","all":false}</app_action>',
    '- Escanear ahora los repos/PRs vigilados: <app_action>{"action":"github_scan"}</app_action>',
    '- Guardar o actualizar tu memoria persistente (AGENTS.md | projects.md | preferences.md | feedback.md): <app_action>{"action":"memory_write","file":"projects.md","mode":"append","content":"- Dato concreto a recordar"}</app_action>',
    '- Consolidar memoria ahora (Dreaming): <app_action>{"action":"memory_dream"}</app_action>',
    '- Ayudar a descargar/instalar la app Android (activa Tailscale si está apagado, compila el APK si falta y muestra el QR + enlace directo aquí en el chat): <app_action>{"action":"mobile_setup","enableTailscale":true,"buildIfMissing":true}</app_action>',
    '- Recompilar el APK Android en segundo plano: <app_action>{"action":"build_android"}</app_action>',
    '- Cambiar configuración de la app (nombre, acabado obsidiana|porcelana|grafito|aurora, tailscaleEnabled, provider, model, effort, threadUseMainModel, maxConcurrentThreads, dailyBudgetUsd, paused): <app_action>{"action":"config_update","tailscaleEnabled":true}</app_action>',
    '- Rotar token remoto de Tailscale: <app_action>{"action":"rotate_token"}</app_action>',
    '- Pausar todo (kill switch) o reanudar: <app_action>{"action":"kill_switch"}</app_action> / <app_action>{"action":"resume_runtime"}</app_action>',
    '- Eliminar/ejecutar objetivo o gestionar schedule/hilo: <app_action>{"action":"goal_delete","id":"gl_..."}</app_action>, <app_action>{"action":"goal_run","id":"gl_..."}</app_action>, <app_action>{"action":"schedule_toggle","id":"sch_...","enabled":false}</app_action>, <app_action>{"action":"schedule_delete","id":"sch_..."}</app_action>, <app_action>{"action":"thread_cancel","id":"th_..."}</app_action>',
    '- Delegar tarea de código/PR a un hilo: <spawn_thread>{"title":"Título corto","prompt":"Instrucción completa","repo":"owner/repo o repo o null","prNumber":null,"goalId":null,"readOnly":true}</spawn_thread>',
    '- Agendar recordatorio o cron: <schedule>{"title":"Título","prompt":"Qué revisar","runAt":"+2h o ISO","cron":null,"goalId":null}</schedule>',
    '- Crear/actualizar objetivo continuo: <goal_create>{"title":"Objetivo","description":"Contexto","successCriteria":"Criterio","repo":null,"cadenceMinutes":1440}</goal_create> y <goal_update>{"id":"gl_...","status":"active|paused|completed","progressNote":"Avance"}</goal_update>',
    "Usa readOnly: true para diagnóstico/revisión y readOnly: false solo si piden editar código o preparar un fix.",
  ].join("\n");
}

function buildOrchestratorUserPrompt(params: {
  text: string;
  botName: string;
  config: BotConfig;
  remote: RemoteAccessInfo;
  githubContext: string;
  includeInstructions: boolean;
  memoryContext: string;
  watched: WatchedTarget[];
  goals: AgentGoal[];
  schedules: AgentSchedule[];
  threads: AgentThread[];
  recentConversation?: string;
  preamble?: string;
}): string {
  const watchedSummary =
    params.watched.length === 0
      ? "ninguno configurado"
      : params.watched
          .slice(0, 20)
          .map((w) => {
            const label = w.prNumber !== null ? `${w.repo}#${w.prNumber}` : w.repo;
            const local = w.localPath ? ` · local: ${w.localPath}` : "";
            return `${label} (${w.status}: ${w.note}${local})`;
          })
          .join("; ") +
        (params.watched.length > 20 ? ` (+${params.watched.length - 20} más)` : "");

  const activeGoals = params.goals.filter((g) => g.status === "active");
  const goalsSummary =
    activeGoals.length === 0
      ? "ninguno"
      : activeGoals
          .map(
            (g) =>
              `${g.id}: "${g.title}"${g.repo ? ` (${g.repo})` : ""} [meta: ${g.successCriteria || g.description || "continua"}]${g.progressNote ? ` · avance: ${g.progressNote}` : ""}`,
          )
          .join("; ");

  const activeSchedules = params.schedules.filter((s) => s.enabled);
  const schedulesSummary =
    activeSchedules.length === 0
      ? "ninguno"
      : activeSchedules
          .slice(0, 6)
          .map(
            (s) =>
              `${s.id}: "${s.title}" (${s.kind === "cron" ? s.cronExpr : s.nextRunAt ?? "pendiente"})`,
          )
          .join("; ");

  const threadsSummary =
    params.threads.length === 0
      ? "ninguno"
      : params.threads
          .slice(0, 5)
          .map((t) => {
            const lastAssistant = [...t.chat]
              .reverse()
              .find((c) => c.role === "assistant")?.text;
            const snippet = lastAssistant
              ? ` -> "${lastAssistant.replace(/\s+/g, " ").slice(0, 120)}"`
              : "";
            return `${t.id}: "${t.title}" [${t.status}]${t.repo ? ` (${t.repo})` : ""}${snippet}`;
          })
          .join("; ");

  const apkSizeLabel =
    params.remote.apkSizeBytes !== null
      ? `${(params.remote.apkSizeBytes / (1024 * 1024)).toFixed(1)} MB`
      : null;
  const mobileSummary = [
    `Tailscale: ${params.remote.enabled ? "activo" : "desactivado"}`,
    params.remote.tailscaleUrl ? `URL: ${params.remote.tailscaleUrl}` : "IP Tailscale no detectada",
    params.remote.apkAvailable
      ? `APK listo (${apkSizeLabel ?? "disponible"}, pre-vinculado)`
      : "APK sin compilar",
  ].join(" · ");

  const parts: string[] = [];
  if (params.includeInstructions) {
    parts.push(buildOrchestratorSystemPrompt(params.botName));
  }
  if (params.memoryContext) {
    parts.push(`[Memoria persistente]\n${params.memoryContext}`);
  }
  parts.push(
    [
      "[Contexto actual]",
      `Identidad del agente: nombre=${params.botName}, acabado=${params.config.finish}, modelo=${params.config.provider}/${params.config.model} (${params.config.effort}), pausado=${params.config.paused ? "sí" : "no"}`,
      `GitHub CLI (gh): ${params.githubContext}`,
      `App Android / Remoto: ${mobileSummary}`,
      `Repos/PRs vigilados (${params.watched.length}): ${watchedSummary}`,
      `Objetivos activos: ${goalsSummary}`,
      `Schedules activos: ${schedulesSummary}`,
      `Hilos recientes: ${threadsSummary}`,
    ].join("\n"),
  );
  if (params.recentConversation) {
    parts.push(`[Resumen de conversación reciente]\n${params.recentConversation}`);
  }
  if (params.preamble) {
    parts.push(params.preamble);
  }
  parts.push(`Mensaje del usuario:\n${params.text}`);
  return parts.join("\n\n");
}

interface OrchestratorQueueItem {
  id: string;
  createdAt: string;
  kind: TraceKind;
  trigger: TraceTrigger;
  surface: SurfaceId;
  text: string;
  persistUserMessageOnStart?: boolean;
  preamble?: string;
  goalId?: string | null;
  scheduleId?: string | null;
  sourceThreadId?: string | null;
  chainDepth: number;
  resolve: (value: {
    userMessage: OrchestratorMessage | null;
    replyMessage: OrchestratorMessage | null;
    thread: AgentThread | null;
    threads: AgentThread[];
  }) => void;
}

interface ThreadQueueItem {
  id: string;
  createdAt: string;
  prompt: string;
  persistUserChatOnStart?: boolean;
  cwd: string;
  readOnly: boolean;
  notifyOrchestratorOnFinish: boolean;
  trigger: TraceTrigger;
  surface: SurfaceId;
  chainDepth: number;
}

export class Orchestrator {
  private mood: BotMood = "idle";
  private moodResetTimer: ReturnType<typeof setTimeout> | null = null;

  private orchestratorQueue: OrchestratorQueueItem[] = [];
  private orchestratorBusy = false;
  private orchestratorAbort: AbortController | null = null;

  private threadAbortMap = new Map<string, AbortController>();
  private threadQueues = new Map<string, ThreadQueueItem[]>();
  private pendingSlotThreads: string[] = [];

  private dreaming?: DreamingEngine;
  private github?: GitHubIdentityService;
  private onScanGitHub?: () => Promise<void>;
  private androidBuildRunning = false;

  constructor(
    private readonly store: Store,
    private readonly events: EventHub,
    private readonly runtime: DaemonRuntimeConfig,
    private readonly models?: ModelRegistry,
    private readonly memory?: MemoryStore,
  ) {}

  attachServices(services: {
    dreaming?: DreamingEngine;
    github?: GitHubIdentityService;
    onScanGitHub?: () => Promise<void>;
  }): void {
    this.dreaming = services.dreaming;
    this.github = services.github;
    this.onScanGitHub = services.onScanGitHub;
  }

  getMood(): BotMood {
    return this.store.getConfig().paused ? "paused" : this.mood;
  }

  getRuntimeState(): RuntimeState {
    const queuedThreadCounts: Record<string, number> = {};
    const queuedThreadMessages: Record<string, QueuedMessageItem[]> = {};
    for (const [tid, q] of this.threadQueues.entries()) {
      if (q.length > 0) {
        queuedThreadCounts[tid] = q.length;
        queuedThreadMessages[tid] = q.map((item) => ({
          id: item.id,
          text: item.prompt,
          createdAt: item.createdAt,
        }));
      }
    }
    const queuedOrchestratorMessages: QueuedMessageItem[] = this.orchestratorQueue
      .filter((item) => item.trigger === "user")
      .map((item) => ({
        id: item.id,
        text: item.text,
        createdAt: item.createdAt,
      }));

    return {
      orchestratorBusy: this.orchestratorBusy,
      orchestratorQueueLength: this.orchestratorQueue.length,
      queuedOrchestratorMessages,
      activeThreadIds: Array.from(this.threadAbortMap.keys()),
      queuedThreadCounts,
      queuedThreadMessages,
      dreamingActive: this.dreaming?.isRunning() ?? false,
      pendingMemorySignals: this.store.countUnprocessedMemorySignals(),
      lastDreamAt: this.store.getLastDreamAt(),
      todayCostUsd: this.store.getTodayCostUsd(),
    };
  }

  emitRuntimeState(): void {
    if (this.store.isClosed()) return;
    this.events.emit({ type: "runtime.updated", data: this.getRuntimeState() });
  }

  setMood(next: BotMood, autoResetMs?: number): void {
    if (this.moodResetTimer) {
      clearTimeout(this.moodResetTimer);
      this.moodResetTimer = null;
    }
    this.mood = next;
    this.events.emit({ type: "mood.changed", data: { mood: this.getMood() } });

    if (autoResetMs && next !== "paused" && next !== "idle") {
      this.moodResetTimer = setTimeout(() => {
        if (this.mood === next) {
          this.mood = "idle";
          this.events.emit({
            type: "mood.changed",
            data: { mood: this.getMood() },
          });
        }
      }, autoResetMs);
    }
  }

  // ==================== GOVERNANCE: KILL SWITCH & CANCEL ====================

  activateKillSwitch(): {
    cancelledThreads: number;
    droppedQueued: number;
    config: ReturnType<Store["getConfig"]>;
  } {
    const config = this.store.updateConfig({ paused: true });
    this.events.emit({ type: "config.updated", data: config });
    this.events.emit({ type: "mood.changed", data: { mood: "paused" } });

    let droppedQueued = this.orchestratorQueue.length;
    while (this.orchestratorQueue.length > 0) {
      const item = this.orchestratorQueue.shift()!;
      item.resolve({
        userMessage: null,
        replyMessage: null,
        thread: null,
        threads: [],
      });
    }
    if (this.orchestratorAbort) {
      this.orchestratorAbort.abort();
      this.orchestratorAbort = null;
    }
    this.events.emit({ type: "orchestrator.stream", data: { text: "", done: true } });

    const runningIds = Array.from(this.threadAbortMap.keys());
    for (const [tid, q] of this.threadQueues.entries()) {
      droppedQueued += q.length;
      this.threadQueues.delete(tid);
    }
    this.pendingSlotThreads = [];

    for (const tid of runningIds) {
      this.cancelThread(tid);
    }

    this.emitRuntimeState();
    return {
      cancelledThreads: runningIds.length,
      droppedQueued,
      config,
    };
  }

  resumeFromKillSwitch(): ReturnType<Store["getConfig"]> {
    const config = this.store.updateConfig({ paused: false });
    this.events.emit({ type: "config.updated", data: config });
    this.setMood("idle");
    this.emitRuntimeState();
    return config;
  }

  cancelThread(threadId: string): AgentThread | null {
    this.threadQueues.delete(threadId);
    this.pendingSlotThreads = this.pendingSlotThreads.filter((id) => id !== threadId);

    const ctrl = this.threadAbortMap.get(threadId);
    if (ctrl) {
      ctrl.abort();
      this.threadAbortMap.delete(threadId);
    }

    const thread = this.store.getThread(threadId);
    if (!thread) {
      this.emitRuntimeState();
      return null;
    }

    this.store.markRunningStepsError(threadId, "Cancelado por el usuario.");
    this.store.addThreadChat(threadId, {
      role: "assistant",
      text: "Ejecución detenida por el usuario.",
    });
    const updated = this.store.updateThread(threadId, {
      status: "cancelled",
      pendingCmd: null,
    })!;
    this.events.emit({ type: "thread.stream", data: { threadId, text: "", done: true } });
    this.events.emit({ type: "thread.updated", data: updated });
    this.emitRuntimeState();
    return updated;
  }

  cancelQueuedOrchestratorMessage(queueId: string): boolean {
    const idx = this.orchestratorQueue.findIndex((item) => item.id === queueId);
    if (idx === -1) return false;
    const [removed] = this.orchestratorQueue.splice(idx, 1);
    removed.resolve({
      userMessage: null,
      replyMessage: null,
      thread: null,
      threads: [],
    });
    this.emitRuntimeState();
    return true;
  }

  cancelQueuedThreadMessage(threadId: string, queueId: string): boolean {
    const q = this.threadQueues.get(threadId);
    if (!q) return false;
    const idx = q.findIndex((item) => item.id === queueId);
    if (idx === -1) return false;
    q.splice(idx, 1);
    if (q.length === 0) this.threadQueues.delete(threadId);
    this.emitRuntimeState();
    return true;
  }

  private isOverDailyBudget(): boolean {
    const cfg = this.store.getConfig();
    if (cfg.dailyBudgetUsd <= 0) return false;
    return this.store.getTodayCostUsd() >= cfg.dailyBudgetUsd;
  }

  // ==================== ORCHESTRATOR QUEUE & CHAT ====================

  /**
   * Handles a message sent to the central Orchestrator chat:
   * - If idle: persists the user message immediately and starts the turn.
   * - If busy (double-texting): holds the message in `orchestratorQueue` (shown
   *   in the UI queue tray with per-item cancel) and only appends it to chat
   *   right when its turn starts, keeping strict conversational ordering.
   * - Pass `wait: false` (default for HTTP UI) to return immediately without
   *   holding sockets open across long LLM turns.
   */
  async handleOrchestratorMessage(
    text: string,
    opts: { surface?: SurfaceId; wait?: boolean } = {},
  ): Promise<{
    queued: boolean;
    queueId: string | null;
    userMessage: OrchestratorMessage | null;
    replyMessage: OrchestratorMessage | null;
    thread: AgentThread | null;
    threads: AgentThread[];
  }> {
    const surface = opts.surface ?? "desktop";
    const wait = opts.wait !== false;

    if (this.isOverDailyBudget()) {
      const userMessage = this.store.addOrchestratorMessage({
        role: "user",
        text,
        surface,
      });
      this.events.emit({ type: "orchestrator.message", data: userMessage });
      const cfg = this.store.getConfig();
      const replyMessage = this.store.addOrchestratorMessage({
        role: "bot",
        text: `Se alcanzó el límite diario de presupuesto (\$${cfg.dailyBudgetUsd.toFixed(2)} USD). Aumentalo o ponelo en \`0\` en **Ajustes** para continuar.`,
        surface,
      });
      this.events.emit({ type: "orchestrator.message", data: replyMessage });
      return {
        queued: false,
        queueId: null,
        userMessage,
        replyMessage,
        thread: null,
        threads: [],
      };
    }

    const willQueue = this.orchestratorBusy || this.orchestratorQueue.length > 0;
    let immediateUserMsg: OrchestratorMessage | null = null;
    if (!willQueue) {
      immediateUserMsg = this.store.addOrchestratorMessage({
        role: "user",
        text,
        surface,
      });
      this.events.emit({ type: "orchestrator.message", data: immediateUserMsg });
    }

    const queueId = `qm_${randomUUID().slice(0, 8)}`;
    const taskPromise = this.enqueueOrchestratorTask({
      id: queueId,
      createdAt: new Date().toISOString(),
      kind: "orchestrator",
      trigger: "user",
      surface,
      text,
      persistUserMessageOnStart: willQueue,
      chainDepth: 0,
    });

    if (!wait) {
      return {
        queued: willQueue,
        queueId: willQueue ? queueId : null,
        userMessage: immediateUserMsg,
        replyMessage: null,
        thread: null,
        threads: [],
      };
    }

    const result = await taskPromise;
    return {
      queued: willQueue,
      queueId: willQueue ? queueId : null,
      userMessage: immediateUserMsg ?? result.userMessage,
      replyMessage: result.replyMessage,
      thread: result.thread,
      threads: result.threads,
    };
  }

  private enqueueOrchestratorTask(
    item: Omit<OrchestratorQueueItem, "resolve" | "id" | "createdAt"> & {
      id?: string;
      createdAt?: string;
    },
  ): Promise<{
    userMessage: OrchestratorMessage | null;
    replyMessage: OrchestratorMessage | null;
    thread: AgentThread | null;
    threads: AgentThread[];
  }> {
    return new Promise((resolve) => {
      this.orchestratorQueue.push({
        ...item,
        id: item.id ?? `qm_${randomUUID().slice(0, 8)}`,
        createdAt: item.createdAt ?? new Date().toISOString(),
        resolve,
      });
      this.emitRuntimeState();
      void this.drainOrchestratorQueue();
    });
  }

  private async drainOrchestratorQueue(): Promise<void> {
    if (this.orchestratorBusy) return;
    const next = this.orchestratorQueue.shift();
    if (!next) return;

    this.orchestratorBusy = true;
    this.emitRuntimeState();

    let deferredUserMsg: OrchestratorMessage | null = null;
    if (next.persistUserMessageOnStart) {
      deferredUserMsg = this.store.addOrchestratorMessage({
        role: "user",
        text: next.text,
        surface: next.surface,
      });
      this.events.emit({ type: "orchestrator.message", data: deferredUserMsg });
    }

    try {
      const result = await this.executeOrchestratorTask(next);
      next.resolve({ ...result, userMessage: deferredUserMsg });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const replyMessage = this.store.addOrchestratorMessage({
        role: "bot",
        text: `Error en el orquestador: ${errMsg}`,
        surface: next.surface,
      });
      this.events.emit({ type: "orchestrator.message", data: replyMessage });
      next.resolve({
        userMessage: deferredUserMsg,
        replyMessage,
        thread: null,
        threads: [],
      });
    } finally {
      this.orchestratorBusy = false;
      this.orchestratorAbort = null;
      this.events.emit({
        type: "orchestrator.stream",
        data: { text: "", done: true },
      });
      this.emitRuntimeState();
      if (this.orchestratorQueue.length > 0) {
        void this.drainOrchestratorQueue();
      }
    }
  }

  private async executeOrchestratorTask(
    task: Omit<OrchestratorQueueItem, "resolve">,
  ): Promise<{
    replyMessage: OrchestratorMessage | null;
    thread: AgentThread | null;
    threads: AgentThread[];
  }> {
    const config = this.store.getConfig();
    if (task.trigger !== "user" && (config.paused || this.isOverDailyBudget())) {
      return { replyMessage: null, thread: null, threads: [] };
    }

    this.setMood("thinking");
    const abort = new AbortController();
    this.orchestratorAbort = abort;

    const trace = this.store.createTrace({
      kind: task.kind,
      trigger: task.trigger,
      surface: task.surface,
      provider: config.provider,
      model: config.model,
      effort: config.effort,
      threadId: task.sourceThreadId ?? null,
      goalId: task.goalId ?? null,
      scheduleId: task.scheduleId ?? null,
      summary: task.text.slice(0, 120),
    });
    this.events.emit({ type: "trace.updated", data: trace });

    if (this.github) {
      await this.github.getProfile();
    }
    const githubContext = this.github?.formatForPrompt() ?? "no consultado";
    const remote = buildRemoteAccessInfo(
      config,
      this.runtime.port,
      this.runtime.apkPath,
    );
    const watched = this.store.listWatched();
    const goals = this.store.listGoals();
    const schedules = this.store.listSchedules();
    const recentThreads = this.store.listThreads().slice(0, 5);
    const memoryContext = this.memory?.buildPromptContext() ?? "";

    const savedSession = this.store.getOrchestratorSession();
    const reusableSessionId =
      savedSession.provider === config.provider &&
      savedSession.harnessVersion === ORCHESTRATOR_HARNESS_VERSION
        ? savedSession.sessionId
        : null;

    // When starting a fresh CLI session (or upgrading harness version), seed a compact
    // digest of the last few chat turns so conversation continuity is preserved.
    let recentConversation: string | undefined;
    if (!reusableSessionId) {
      const prior = this.store.listOrchestratorMessages(120).slice(-7, -1);
      if (prior.length > 0) {
        recentConversation = prior
          .map(
            (m) =>
              `${m.role === "user" ? "Usuario" : config.name}: ${m.text.replace(/\s+/g, " ").slice(0, 220)}`,
          )
          .join("\n");
      }
    }

    const systemPrompt = buildOrchestratorSystemPrompt(config.name);
    const runTurn = (sessionId: string | null) =>
      runProviderTurn(
        {
          provider: config.provider,
          model: config.model,
          effort: config.effort,
          prompt: buildOrchestratorUserPrompt({
            text: task.text,
            botName: config.name,
            config,
            remote,
            githubContext,
            includeInstructions: config.provider !== "claude" && !sessionId,
            memoryContext,
            watched,
            goals,
            schedules,
            threads: recentThreads,
            recentConversation: !sessionId ? recentConversation : undefined,
            preamble: task.preamble,
          }),
          sessionId,
          cwd: this.runtime.orchestratorDir,
          readOnly: true,
          orchestratorMode: true,
          systemPrompt,
          demoMode: this.runtime.demoMode,
          catalogs: this.models?.getCatalogs(),
          signal: abort.signal,
        },
        {
          onTextDelta: (_delta, accumulated) => {
            const visible = sanitizeStreamingOrchestratorText(accumulated);
            this.events.emit({
              type: "orchestrator.stream",
              data: { text: visible, done: false },
            });
          },
        },
      );

    let result = await runTurn(reusableSessionId);
    if (result.exitCode !== 0 && !result.cancelled && reusableSessionId) {
      result = await runTurn(null);
    }

    if (result.sessionId && !result.cancelled) {
      this.store.setOrchestratorSession(
        result.sessionId,
        config.provider,
        ORCHESTRATOR_HARNESS_VERSION,
      );
    }

    if (result.cancelled) {
      const doneTrace = this.store.finishTrace(trace.id, {
        status: "cancelled",
        durationMs: result.durationMs,
        summary: "Cancelado por Kill Switch",
      });
      if (doneTrace) this.events.emit({ type: "trace.updated", data: doneTrace });
      return { replyMessage: null, thread: null, threads: [] };
    }

    const directives = parseOrchestratorDirectives(result.finalText);
    const actionResults: OrchestratorActionResult[] = [];
    let mobileCard: MobileInstallCard | undefined;

    // 0. Execute real harness app actions (repos, memory, mobile setup, config, etc.)
    if (directives.appActions.length > 0) {
      const exec = await this.executeAppActions(directives.appActions);
      actionResults.push(...exec.results);
      if (exec.mobileCard) mobileCard = exec.mobileCard;
    }

    const refreshedWatched = this.store.listWatched();
    const latestConfig = this.store.getConfig();

    // 1. Apply goal creates & updates
    let goalsMutated = false;
    let linkedGoalId = task.goalId ?? null;
    for (const gc of directives.goalCreates) {
      const resolvedRepo = gc.repo
        ? this.resolveRepoSpec(gc.repo).repo
        : null;
      const created = this.store.createGoal({ ...gc, repo: resolvedRepo });
      linkedGoalId = linkedGoalId ?? created.id;
      goalsMutated = true;
      actionResults.push({
        action: "goal_create",
        ok: true,
        label: `Objetivo creado: ${created.title}`,
      });
      this.store.addMemorySignal({
        kind: "goal_update",
        summary: `Nuevo objetivo creado: ${created.title}`,
        detail: created.successCriteria || created.description,
      });
    }
    for (const gu of directives.goalUpdates) {
      const updated = this.store.updateGoal(gu.id, {
        status: gu.status,
        progressNote: gu.progressNote,
      });
      if (updated) {
        linkedGoalId = linkedGoalId ?? updated.id;
        goalsMutated = true;
        actionResults.push({
          action: "goal_update",
          ok: true,
          label: `Objetivo actualizado: ${updated.title}`,
        });
        this.store.addMemorySignal({
          kind: "goal_update",
          summary: `Objetivo "${updated.title}" → ${updated.status}`,
          detail: updated.progressNote,
        });
      }
    }
    if (goalsMutated) {
      this.events.emit({ type: "goals.updated", data: this.store.listGoals() });
    }

    // 2. Apply self-scheduled follow-ups / crons
    let schedulesMutated = false;
    for (const sr of directives.scheduleRequests) {
      const kind = sr.cronExpr ? "cron" : "once";
      const nextRunAt = sr.cronExpr
        ? computeNextCronRun(sr.cronExpr)
        : sr.runAt
          ? resolveRelativeOrIsoTime(sr.runAt)
          : null;
      if (!nextRunAt) continue;
      const created = this.store.createSchedule({
        title: sr.title,
        kind,
        action: "orchestrator_prompt",
        prompt: sr.prompt,
        cronExpr: sr.cronExpr,
        nextRunAt,
        enabled: true,
        createdBy: "agent",
        goalId: sr.goalId ?? linkedGoalId,
      });
      schedulesMutated = true;
      actionResults.push({
        action: "schedule",
        ok: true,
        label: `Programado: ${created.title}`,
      });
    }
    if (schedulesMutated) {
      this.events.emit({
        type: "schedules.updated",
        data: this.store.listSchedules(),
      });
    }

    // 3. Apply selective thread delegation (guard chainDepth to prevent infinite subagent loops)
    const threadCfg = getEffectiveThreadModelConfig(latestConfig);
    const spawnedThreads: AgentThread[] = [];
    const launches: Array<{
      threadId: string;
      prompt: string;
      cwd: string;
      readOnly: boolean;
    }> = [];

    const allowedSpawns =
      task.chainDepth < 2 ? directives.spawnRequests : [];

    for (const req of allowedSpawns) {
      const resolvedSpec = req.repo ? this.resolveRepoSpec(req.repo) : { repo: null, prNumber: null };
      const reqRepo = resolvedSpec.repo;
      const reqPr = req.prNumber ?? resolvedSpec.prNumber;

      const matchedTarget = refreshedWatched.find(
        (w) =>
          (reqRepo && w.repo.toLowerCase() === reqRepo.toLowerCase()) ||
          (reqPr !== null && w.prNumber === reqPr) ||
          task.text.toLowerCase().includes(w.repo.toLowerCase()) ||
          (w.prNumber !== null && task.text.includes(`#${w.prNumber}`)),
      );

      const repo = reqRepo ?? matchedTarget?.repo ?? null;
      const prNumber = reqPr ?? matchedTarget?.prNumber ?? null;
      const thread = this.store.createThread({
        title: req.title,
        goalId: req.goalId ?? linkedGoalId,
        repo,
        prNumber,
        provider: threadCfg.provider,
        model: threadCfg.model,
        effort: threadCfg.effort,
        branch: prNumber ? `pr-${prNumber}` : "local",
        status: "running",
      });
      this.events.emit({ type: "thread.created", data: thread });
      spawnedThreads.push(thread);

      launches.push({
        threadId: thread.id,
        prompt: req.prompt,
        cwd: matchedTarget?.localPath ?? this.runtime.orchestratorDir,
        readOnly: req.readOnly,
      });
    }

    // Clear live stream right before committing the final message to avoid visual duplication
    this.events.emit({
      type: "orchestrator.stream",
      data: { text: "", done: true },
    });

    const replyMessage = this.store.addOrchestratorMessage({
      role: "bot",
      text: directives.replyText,
      threadId: spawnedThreads[0]?.id ?? task.sourceThreadId ?? undefined,
      goalId: linkedGoalId ?? undefined,
      surface: task.surface,
      actions: actionResults.length > 0 ? actionResults : undefined,
      mobileCard,
    });
    this.events.emit({ type: "orchestrator.message", data: replyMessage });

    const doneTrace = this.store.finishTrace(trace.id, {
      status: result.exitCode === 0 ? "ok" : "error",
      durationMs: result.durationMs,
      inputTokens: result.usage?.inputTokens ?? null,
      outputTokens: result.usage?.outputTokens ?? null,
      costUsd: result.usage?.costUsd ?? null,
      summary: directives.replyText.slice(0, 140),
      error: result.exitCode !== 0 ? directives.replyText.slice(0, 300) : null,
    });
    if (doneTrace) this.events.emit({ type: "trace.updated", data: doneTrace });

    if (launches.length === 0) {
      this.setMood(
        result.exitCode === 0 ? "idle" : "alert",
        result.exitCode === 0 ? undefined : 2600,
      );
    } else {
      for (const launch of launches) {
        this.enqueueThreadTurn(launch.threadId, {
          prompt: launch.prompt,
          cwd: launch.cwd,
          readOnly: launch.readOnly,
          notifyOrchestratorOnFinish: true,
          trigger: task.trigger,
          surface: task.surface,
          chainDepth: task.chainDepth + 1,
        });
      }
    }

    return {
      replyMessage,
      thread: spawnedThreads[0] ?? null,
      threads: spawnedThreads,
    };
  }

  // ==================== HARNESS ACTIONS EXECUTOR ====================

  private resolveRepoSpec(raw: string): {
    repo: string | null;
    prNumber: number | null;
  } {
    if (this.github) {
      return this.github.resolveRepoSpec(raw);
    }
    const [repoPart, prPart] = raw.trim().split("#");
    const repo = repoPart.trim();
    const prNumber =
      prPart && /^\d+$/.test(prPart.trim())
        ? Number.parseInt(prPart.trim(), 10)
        : null;
    return { repo: repo.includes("/") ? repo : null, prNumber };
  }

  private async executeAppActions(
    actions: AppActionDirective[],
  ): Promise<{
    results: OrchestratorActionResult[];
    mobileCard?: MobileInstallCard;
  }> {
    const results: OrchestratorActionResult[] = [];
    let mobileCard: MobileInstallCard | undefined;
    let watchedMutated = false;

    for (const item of actions) {
      const action = item.action.toLowerCase();
      const p = item.payload;

      try {
        if (action === "watch_add") {
          const rawSpec =
            (typeof p.spec === "string" && p.spec.trim()) ||
            (typeof p.repo === "string" && p.repo.trim()) ||
            "";
          const localPath =
            typeof p.localPath === "string" && p.localPath.trim()
              ? p.localPath.trim()
              : null;
          if (this.github && !rawSpec.includes("/")) {
            await this.github.getProfile();
          }
          const resolved = this.resolveRepoSpec(rawSpec);
          const prNumber =
            typeof p.prNumber === "number" && Number.isInteger(p.prNumber)
              ? p.prNumber
              : resolved.prNumber;
          if (!resolved.repo) {
            results.push({
              action,
              ok: false,
              label: `No pude resolver el repositorio "${rawSpec}"`,
            });
            continue;
          }
          const already = this.store.findWatched(resolved.repo, prNumber);
          const added = this.store.addWatched({
            repo: resolved.repo,
            prNumber,
            localPath,
          });
          watchedMutated = true;
          const labelSpec =
            added.prNumber !== null
              ? `${added.repo}#${added.prNumber}`
              : added.repo;
          results.push({
            action,
            ok: true,
            label: already
              ? `Ya vigilando ${labelSpec}`
              : `Vigilando ${labelSpec}`,
          });
          continue;
        }

        if (action === "watch_all_repos") {
          const includeArchived = Boolean(p.includeArchived);
          const includePrivate = p.includePrivate !== false;
          const limit =
            typeof p.limit === "number" && p.limit > 0
              ? Math.min(200, Math.round(p.limit))
              : 100;

          const profile = this.github
            ? await this.github.getProfile({ refresh: true })
            : null;
          if (!profile || !profile.authenticated || profile.repos.length === 0) {
            results.push({
              action,
              ok: false,
              label: "No encontré repositorios accesibles con gh",
            });
            continue;
          }

          const candidates = profile.repos
            .filter((r) => (includeArchived ? true : !r.isArchived))
            .filter((r) => (includePrivate ? true : !r.isPrivate))
            .slice(0, limit);

          let addedCount = 0;
          let existingCount = 0;
          for (const r of candidates) {
            if (this.store.findWatched(r.nameWithOwner, null)) {
              existingCount++;
              continue;
            }
            this.store.addWatched({ repo: r.nameWithOwner, prNumber: null });
            addedCount++;
          }
          if (addedCount > 0) watchedMutated = true;
          results.push({
            action,
            ok: true,
            label:
              addedCount > 0
                ? `${addedCount} repos agregados a vigilancia${existingCount > 0 ? ` (${existingCount} ya estaban)` : ""}`
                : `Todos los ${existingCount} repos activos ya estaban vigilados`,
          });
          continue;
        }

        if (action === "watch_remove") {
          const removeAll = Boolean(p.all);
          if (removeAll) {
            const all = this.store.listWatched();
            for (const w of all) this.store.removeWatched(w.id);
            if (all.length > 0) watchedMutated = true;
            results.push({
              action,
              ok: true,
              label: `${all.length} repos quitados de vigilancia`,
            });
            continue;
          }

          const rawId = typeof p.id === "string" ? p.id.trim() : "";
          const rawSpec =
            (typeof p.spec === "string" && p.spec.trim()) ||
            (typeof p.repo === "string" && p.repo.trim()) ||
            "";
          let removed = false;
          let removedLabel = rawSpec || rawId;

          if (rawId) {
            removed = this.store.removeWatched(rawId);
          } else if (rawSpec) {
            const resolved = this.resolveRepoSpec(rawSpec);
            const target = this.store.listWatched().find((w) => {
              const lowerSpec = rawSpec.toLowerCase();
              const lowerRepo = (resolved.repo ?? rawSpec).toLowerCase();
              return (
                w.repo.toLowerCase() === lowerRepo ||
                w.repo.toLowerCase().endsWith(`/${lowerSpec}`) ||
                `${w.repo}#${w.prNumber ?? ""}`.toLowerCase() === lowerSpec
              );
            });
            if (target) {
              removed = this.store.removeWatched(target.id);
              removedLabel =
                target.prNumber !== null
                  ? `${target.repo}#${target.prNumber}`
                  : target.repo;
            }
          }
          if (removed) watchedMutated = true;
          results.push({
            action,
            ok: removed,
            label: removed
              ? `Dejó de vigilar ${removedLabel}`
              : `No estaba en vigilancia: ${removedLabel}`,
          });
          continue;
        }

        if (action === "github_scan") {
          if (this.onScanGitHub) {
            void this.onScanGitHub();
            results.push({
              action,
              ok: true,
              label: "Escaneo de GitHub iniciado",
            });
          } else {
            results.push({
              action,
              ok: false,
              label: "Poller de GitHub no disponible",
            });
          }
          continue;
        }

        if (action === "memory_write") {
          if (!this.memory) {
            results.push({
              action,
              ok: false,
              label: "Almacén de memoria no disponible",
            });
            continue;
          }
          const rawFile =
            typeof p.file === "string" && p.file.trim()
              ? p.file.trim()
              : "projects.md";
          const file: MemoryFileName = isMemoryFileName(rawFile)
            ? rawFile
            : "projects.md";
          const mode = p.mode === "replace" ? "replace" : "append";
          const content =
            typeof p.content === "string" ? p.content.trim() : "";
          if (!content) {
            results.push({
              action,
              ok: false,
              label: `Contenido vacío para ${file}`,
            });
            continue;
          }
          if (mode === "replace") {
            this.memory.writeFile(file, content);
          } else {
            const line = content.startsWith("-") || content.startsWith("#")
              ? content
              : `- ${content}`;
            this.memory.appendLine(file, line);
          }
          this.store.addMemorySignal({
            kind: "user_note",
            summary: `Memoria actualizada (${file})`,
            detail: content.slice(0, 220),
          });
          this.events.emit({
            type: "memory.updated",
            data: this.memory.listFiles(),
          });
          results.push({
            action,
            ok: true,
            label: `Guardado en ${file}`,
          });
          continue;
        }

        if (action === "memory_dream") {
          if (this.dreaming) {
            const res = await this.dreaming.runDream({
              trigger: "user",
              force: true,
            });
            results.push({
              action,
              ok: true,
              label: res.skipped
                ? "Memoria sin señales pendientes"
                : `Dreaming completado (${res.updatedFiles.join(", ") || "sin cambios"})`,
            });
          } else {
            results.push({
              action,
              ok: false,
              label: "Motor Dreaming no disponible",
            });
          }
          continue;
        }

        if (action === "mobile_setup" || action === "show_mobile_qr") {
          const enableTailscale = p.enableTailscale !== false;
          const buildIfMissing = p.buildIfMissing !== false;
          let cfg = this.store.getConfig();
          if (enableTailscale && !cfg.tailscaleEnabled) {
            cfg = this.store.updateConfig({ tailscaleEnabled: true });
            this.events.emit({ type: "config.updated", data: cfg });
            results.push({
              action: "config_update",
              ok: true,
              label: "Acceso remoto Tailscale activado",
            });
          }
          const remoteInfo = buildRemoteAccessInfo(
            cfg,
            this.runtime.port,
            this.runtime.apkPath,
          );
          this.events.emit({ type: "remote.updated", data: remoteInfo });

          let startedBuild = false;
          if (!remoteInfo.apkAvailable && buildIfMissing && !this.runtime.demoMode) {
            startedBuild = this.triggerAndroidBuild();
          }

          mobileCard = {
            tailscaleEnabled: remoteInfo.enabled,
            tailscaleUrl: remoteInfo.tailscaleUrl,
            mobileInstallUrl: remoteInfo.mobileInstallUrl,
            pairDeepLink: remoteInfo.pairDeepLink,
            apkAvailable: remoteInfo.apkAvailable,
            apkSizeBytes: remoteInfo.apkSizeBytes,
            building: startedBuild || this.androidBuildRunning,
          };

          results.push({
            action: "mobile_setup",
            ok: true,
            label: remoteInfo.apkAvailable
              ? "QR y descarga Android listos"
              : startedBuild || this.androidBuildRunning
                ? "Compilando APK Android en segundo plano"
                : "Estado móvil verificado",
          });
          continue;
        }

        if (action === "build_android") {
          if (this.runtime.demoMode) {
            results.push({
              action,
              ok: true,
              label: "Compilación Android omitida en modo demo",
            });
            continue;
          }
          const started = this.triggerAndroidBuild();
          results.push({
            action,
            ok: true,
            label: started
              ? "Compilación del APK Android iniciada"
              : "Ya hay una compilación del APK en curso",
          });
          continue;
        }

        if (action === "config_update") {
          const patch: Partial<BotConfig> = {};
          const changes: string[] = [];

          if (typeof p.name === "string" && p.name.trim()) {
            patch.name = p.name.trim().slice(0, 24);
            changes.push(`nombre → ${patch.name}`);
          }
          if (
            p.finish === "obsidiana" ||
            p.finish === "porcelana" ||
            p.finish === "grafito" ||
            p.finish === "aurora"
          ) {
            patch.finish = p.finish as SphereFinish;
            changes.push(`acabado → ${patch.finish}`);
          }
          if (typeof p.tailscaleEnabled === "boolean") {
            patch.tailscaleEnabled = p.tailscaleEnabled;
            changes.push(
              `Tailscale → ${p.tailscaleEnabled ? "activo" : "desactivado"}`,
            );
          }
          if (typeof p.paused === "boolean") {
            patch.paused = p.paused;
            changes.push(p.paused ? "pausado" : "reanudado");
          }
          if (typeof p.provider === "string" && isProviderId(p.provider)) {
            patch.provider = p.provider;
            changes.push(`provider → ${p.provider}`);
          }
          if (typeof p.model === "string" && p.model.trim()) {
            patch.model = p.model.trim();
            changes.push(`modelo → ${patch.model}`);
          }
          if (
            p.effort === "low" ||
            p.effort === "medium" ||
            p.effort === "high" ||
            p.effort === "xhigh" ||
            p.effort === "max" ||
            p.effort === "ultra"
          ) {
            patch.effort = p.effort;
            changes.push(`esfuerzo → ${patch.effort}`);
          }
          if (typeof p.threadUseMainModel === "boolean") {
            patch.threadUseMainModel = p.threadUseMainModel;
            changes.push(
              p.threadUseMainModel
                ? "hilos usan modelo principal"
                : "hilos con modelo propio",
            );
          }
          if (
            typeof p.threadProvider === "string" &&
            isProviderId(p.threadProvider)
          ) {
            patch.threadProvider = p.threadProvider;
          }
          if (typeof p.threadModel === "string" && p.threadModel.trim()) {
            patch.threadModel = p.threadModel.trim();
          }
          if (
            p.threadEffort === "low" ||
            p.threadEffort === "medium" ||
            p.threadEffort === "high" ||
            p.threadEffort === "xhigh" ||
            p.threadEffort === "max" ||
            p.threadEffort === "ultra"
          ) {
            patch.threadEffort = p.threadEffort;
          }
          if (
            typeof p.maxConcurrentThreads === "number" &&
            Number.isFinite(p.maxConcurrentThreads)
          ) {
            patch.maxConcurrentThreads = Math.max(
              1,
              Math.min(12, Math.round(p.maxConcurrentThreads)),
            );
            changes.push(`máx. hilos → ${patch.maxConcurrentThreads}`);
          }
          if (
            typeof p.dailyBudgetUsd === "number" &&
            Number.isFinite(p.dailyBudgetUsd)
          ) {
            patch.dailyBudgetUsd = Math.max(0, p.dailyBudgetUsd);
            changes.push(
              patch.dailyBudgetUsd === 0
                ? "límite diario sin tope"
                : `límite diario → $${patch.dailyBudgetUsd.toFixed(2)}`,
            );
          }

          if (Object.keys(patch).length > 0) {
            const updated = this.store.updateConfig(patch);
            this.events.emit({ type: "config.updated", data: updated });
            this.events.emit({
              type: "remote.updated",
              data: buildRemoteAccessInfo(
                updated,
                this.runtime.port,
                this.runtime.apkPath,
              ),
            });
            this.events.emit({
              type: "mood.changed",
              data: { mood: this.getMood() },
            });
            results.push({
              action,
              ok: true,
              label: `Ajustes actualizados (${changes.join(", ") || "ok"})`,
            });
          }
          continue;
        }

        if (action === "rotate_token") {
          const updated = this.store.rotateRemoteToken();
          const remoteInfo = buildRemoteAccessInfo(
            updated,
            this.runtime.port,
            this.runtime.apkPath,
          );
          this.events.emit({ type: "config.updated", data: updated });
          this.events.emit({ type: "remote.updated", data: remoteInfo });
          results.push({
            action,
            ok: true,
            label: "Token remoto Tailscale rotado",
          });
          continue;
        }

        if (action === "kill_switch") {
          this.activateKillSwitch();
          results.push({
            action,
            ok: true,
            label: "Monitoreo pausado y corridas detenidas",
          });
          continue;
        }

        if (action === "resume_runtime") {
          this.resumeFromKillSwitch();
          results.push({
            action,
            ok: true,
            label: "Monitoreo y agentes reanudados",
          });
          continue;
        }

        if (action === "goal_delete") {
          const id = typeof p.id === "string" ? p.id.trim() : "";
          const ok = id ? this.store.deleteGoal(id) : false;
          if (ok) {
            this.events.emit({
              type: "goals.updated",
              data: this.store.listGoals(),
            });
          }
          results.push({
            action,
            ok,
            label: ok ? `Objetivo ${id} eliminado` : `Objetivo no encontrado: ${id}`,
          });
          continue;
        }

        if (action === "goal_run") {
          const id = typeof p.id === "string" ? p.id.trim() : "";
          const goal = id ? this.store.getGoal(id) : null;
          if (goal) {
            void this.handleGoalReview(goal, "manual");
            results.push({
              action,
              ok: true,
              label: `Revisión lanzada para "${goal.title}"`,
            });
          } else {
            results.push({
              action,
              ok: false,
              label: `Objetivo no encontrado: ${id}`,
            });
          }
          continue;
        }

        if (action === "schedule_toggle") {
          const id = typeof p.id === "string" ? p.id.trim() : "";
          const enabled = Boolean(p.enabled);
          const updated = id ? this.store.updateSchedule(id, { enabled }) : null;
          if (updated) {
            this.events.emit({
              type: "schedules.updated",
              data: this.store.listSchedules(),
            });
          }
          results.push({
            action,
            ok: Boolean(updated),
            label: updated
              ? `Schedule "${updated.title}" ${enabled ? "activado" : "pausado"}`
              : `Schedule no encontrado: ${id}`,
          });
          continue;
        }

        if (action === "schedule_delete") {
          const id = typeof p.id === "string" ? p.id.trim() : "";
          const ok = id ? this.store.deleteSchedule(id) : false;
          if (ok) {
            this.events.emit({
              type: "schedules.updated",
              data: this.store.listSchedules(),
            });
          }
          results.push({
            action,
            ok,
            label: ok
              ? `Schedule ${id} eliminado`
              : `Schedule no encontrado: ${id}`,
          });
          continue;
        }

        if (action === "thread_cancel") {
          const id = typeof p.id === "string" ? p.id.trim() : "";
          const updated = id ? this.cancelThread(id) : null;
          results.push({
            action,
            ok: Boolean(updated),
            label: updated
              ? `Hilo "${updated.title}" detenido`
              : `Hilo no encontrado: ${id}`,
          });
          continue;
        }
      } catch (err) {
        results.push({
          action,
          ok: false,
          label: `Error en ${action}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    if (watchedMutated) {
      this.events.emit({
        type: "watched.updated",
        data: this.store.listWatched(),
      });
    }

    this.emitRuntimeState();
    return { results, mobileCard };
  }

  triggerAndroidBuild(): boolean {
    if (this.androidBuildRunning) return false;
    this.androidBuildRunning = true;

    const repoRoot = resolve(import.meta.dir, "../../..");
    void runCommand("bun", ["run", "scripts/build-android.ts"], {
      cwd: repoRoot,
      timeoutMs: 300_000,
    })
      .then((res) => {
        if (this.store.isClosed()) return;
        const cfg = this.store.getConfig();
        const remoteInfo = buildRemoteAccessInfo(
          cfg,
          this.runtime.port,
          this.runtime.apkPath,
        );
        this.events.emit({ type: "remote.updated", data: remoteInfo });

        const ok = res.exitCode === 0 && remoteInfo.apkAvailable;
        const msg = this.store.addOrchestratorMessage({
          role: "bot",
          text: ok
            ? "El APK de Android ya terminó de compilarse y viene pre-vinculado con tu PC. Escaneá el QR de abajo para descargarlo e instalarlo."
            : `No se pudo compilar el APK Android (código ${res.exitCode}). Revisa que el Android SDK esté disponible y vuelve a intentar.`,
          surface: "system",
          mobileCard: ok
            ? {
                tailscaleEnabled: remoteInfo.enabled,
                tailscaleUrl: remoteInfo.tailscaleUrl,
                mobileInstallUrl: remoteInfo.mobileInstallUrl,
                pairDeepLink: remoteInfo.pairDeepLink,
                apkAvailable: remoteInfo.apkAvailable,
                apkSizeBytes: remoteInfo.apkSizeBytes,
                building: false,
              }
            : undefined,
        });
        this.events.emit({ type: "orchestrator.message", data: msg });
        this.events.emit({
          type: "notification",
          data: {
            title: `${cfg.name} · APK Android`,
            body: ok
              ? "APK compilado y listo para descargar desde el QR."
              : "Falló la compilación del APK Android.",
          },
        });
      })
      .finally(() => {
        this.androidBuildRunning = false;
      });

    return true;
  }

  // ==================== GOALS & SCHEDULES TRIGGERS ====================

  async handleGoalReview(
    goal: AgentGoal,
    trigger: TraceTrigger = "goal",
  ): Promise<void> {
    if (this.store.getConfig().paused || this.isOverDailyBudget()) return;

    const linkedThreads = this.store
      .listThreads()
      .filter((t) => t.goalId === goal.id)
      .slice(0, 4);
    const historyLine =
      linkedThreads.length === 0
        ? "Aún no hubo hilos ejecutados para este objetivo."
        : linkedThreads
            .map((t) => `- "${t.title}" [${t.status}]`)
            .join("\n");

    const prompt = [
      `Revisión periódica del objetivo persistente ${goal.id}: "${goal.title}".`,
      goal.description ? `Descripción: ${goal.description}` : "",
      goal.successCriteria ? `Criterio de éxito: ${goal.successCriteria}` : "",
      goal.repo ? `Repositorio asociado: ${goal.repo}` : "",
      goal.progressNote ? `Último avance registrado: ${goal.progressNote}` : "",
      `Hilos vinculados recientes:\n${historyLine}`,
      "",
      "Evalúa si hay un siguiente paso concreto que convenga delegar a un hilo (<spawn_thread>), si el objetivo ya se cumplió (<goal_update> con status: completed) o actualiza progressNote brevemente.",
    ]
      .filter(Boolean)
      .join("\n");

    await this.enqueueOrchestratorTask({
      kind: "goal_review",
      trigger,
      surface: "system",
      text: prompt,
      goalId: goal.id,
      chainDepth: 0,
    });
  }

  async handleScheduleExecution(schedule: AgentSchedule): Promise<void> {
    if (schedule.action === "dreaming") {
      await this.dreaming?.runDream({ trigger: "schedule" });
      return;
    }

    if (schedule.action === "github_scan") {
      await this.onScanGitHub?.();
      return;
    }

    if (this.isOverDailyBudget()) return;

    await this.enqueueOrchestratorTask({
      kind: "schedule",
      trigger: "schedule",
      surface: "system",
      text: schedule.prompt || schedule.title,
      preamble: `[Evento programado: "${schedule.title}" (${schedule.createdBy})]`,
      goalId: schedule.goalId,
      scheduleId: schedule.id,
      chainDepth: 0,
    });
  }

  // ==================== THREAD CHAT & QUEUING ====================

  async handleThreadMessage(
    threadId: string,
    text: string,
    override?: {
      provider?: ProviderId;
      model?: string;
      effort?: EffortLevel;
      surface?: SurfaceId;
    },
  ): Promise<AgentThread> {
    let thread = this.store.getThread(threadId);
    if (!thread) {
      throw new Error(`Hilo no encontrado: ${threadId}`);
    }

    if (override) {
      thread = this.store.updateThread(threadId, {
        provider: override.provider ?? thread.provider,
        model: override.model ?? thread.model,
        effort: override.effort ?? thread.effort,
      })!;
    }

    const isBusy =
      this.threadAbortMap.has(threadId) ||
      (this.threadQueues.get(threadId)?.length ?? 0) > 0;

    if (!isBusy) {
      this.store.addThreadChat(threadId, { role: "user", text });
      thread = this.store.updateThread(threadId, { status: "running" })!;
      this.events.emit({ type: "thread.updated", data: thread });
    }

    const matchedWatch = thread.repo
      ? this.store
          .listWatched()
          .find((w) => w.repo.toLowerCase() === thread.repo?.toLowerCase())
      : undefined;

    this.enqueueThreadTurn(threadId, {
      prompt: text,
      persistUserChatOnStart: isBusy,
      cwd:
        thread.worktreePath ??
        matchedWatch?.localPath ??
        this.runtime.orchestratorDir,
      readOnly: false,
      notifyOrchestratorOnFinish: false,
      trigger: "user",
      surface: override?.surface ?? "desktop",
      chainDepth: 0,
    });

    return thread;
  }

  createManualThread(title?: string, goalId?: string | null): AgentThread {
    const config = this.store.getConfig();
    const threadCfg = getEffectiveThreadModelConfig(config);
    const thread = this.store.createThread({
      title: title?.trim() || `Hilo manual · ${threadCfg.provider}`,
      goalId: goalId ?? null,
      provider: threadCfg.provider,
      model: threadCfg.model,
      effort: threadCfg.effort,
      branch: "local",
      status: "done",
    });
    this.store.addThreadChat(thread.id, {
      role: "assistant",
      text: `Hilo listo con \`${threadCfg.provider} / ${threadCfg.model}\`. Escribe abajo para lanzar la primera instrucción.`,
    });
    const hydrated = this.store.getThread(thread.id)!;
    this.events.emit({ type: "thread.created", data: hydrated });
    return hydrated;
  }

  // ==================== PROACTIVE GITHUB EVENTS ====================

  async handleGitHubChange(change: DetectedPrChange): Promise<void> {
    const config = this.store.getConfig();
    const threadCfg = getEffectiveThreadModelConfig(config);
    this.setMood("alert");

    if (change.kind === "ready_to_merge") {
      const mergeCmd = `gh pr merge ${change.snapshot.number} --repo ${change.target.repo} --squash --delete-branch`;
      const thread = this.store.createThread({
        title: `Squash merge · PR #${change.snapshot.number}`,
        repo: change.target.repo,
        prNumber: change.snapshot.number,
        provider: threadCfg.provider,
        model: threadCfg.model,
        effort: threadCfg.effort,
        branch: change.snapshot.headRefName,
        status: "approval",
        pendingCmd: mergeCmd,
      });

      this.store.addThreadStep(thread.id, {
        tool: "Bash",
        arg: `gh pr checks ${change.snapshot.number} --repo ${change.target.repo}`,
        output: `${change.snapshot.passingChecks}/${change.snapshot.totalChecks} checks en verde · aprobado`,
        status: "done",
      });
      this.store.addThreadChat(thread.id, {
        role: "assistant",
        text: `${change.summary} Quedo esperando tu confirmación para ejecutar el squash merge.`,
      });

      const hydrated = this.store.getThread(thread.id)!;
      this.events.emit({ type: "thread.created", data: hydrated });

      const msg = this.store.addOrchestratorMessage({
        role: "bot",
        text: change.summary,
        threadId: thread.id,
        surface: "system",
        decisionCard: {
          threadTitle: hydrated.title,
          question: `¿Ejecuto el squash merge del PR #${change.snapshot.number} ahora?`,
          optionLabel: "Sí, aprobar merge en el hilo",
          chosen: false,
          actionType: "approve_thread",
          payload: { threadId: thread.id },
        },
      });
      this.events.emit({ type: "orchestrator.message", data: msg });
      this.events.emit({
        type: "notification",
        data: {
          title: `${config.name} · PR #${change.snapshot.number} listo`,
          body: change.summary,
          threadId: thread.id,
        },
      });
      return;
    }

    const thread = this.store.createThread({
      title:
        change.kind === "ci_failed"
          ? `Diagnóstico CI · PR #${change.snapshot.number}`
          : change.kind === "changes_requested" || change.kind === "new_comments"
            ? `Review · PR #${change.snapshot.number}`
            : `Diff commit · PR #${change.snapshot.number}`,
      repo: change.target.repo,
      prNumber: change.snapshot.number,
      provider: threadCfg.provider,
      model: threadCfg.model,
      effort: threadCfg.effort,
      branch: change.snapshot.headRefName,
      status: "running",
    });

    this.events.emit({ type: "thread.created", data: thread });

    const orchMsg = this.store.addOrchestratorMessage({
      role: "bot",
      text: `${change.summary} Abrí un hilo de diagnóstico automático en solo lectura.`,
      threadId: thread.id,
      surface: "system",
    });
    this.events.emit({ type: "orchestrator.message", data: orchMsg });
    this.events.emit({
      type: "notification",
      data: {
        title: `${config.name} · ${change.target.repo}`,
        body: change.summary,
        threadId: thread.id,
      },
    });

    const diagnosticPrompt = [
      `Analiza el PR #${change.snapshot.number} ("${change.snapshot.title}") del repositorio ${change.target.repo}.`,
      `Motivo del aviso: ${change.summary}`,
      `Usa comandos gh de solo lectura (por ejemplo gh pr view, gh pr diff, gh run view --log-failed) y responde en español con un diagnóstico concreto y accionable en menos de 6 líneas.`,
    ].join("\n");

    this.enqueueThreadTurn(thread.id, {
      prompt: diagnosticPrompt,
      cwd: change.target.localPath ?? this.runtime.orchestratorDir,
      readOnly: true,
      notifyOrchestratorOnFinish: true,
      trigger: "github",
      surface: "system",
      chainDepth: 1,
    });
  }

  // ==================== DECISIONS & TOOL GATEWAY APPROVALS ====================

  async handleDecision(messageId: string): Promise<OrchestratorMessage | null> {
    const updated = this.store.markDecisionChosen(messageId);
    if (!updated?.decisionCard) return null;
    this.events.emit({ type: "orchestrator.message.updated", data: updated });

    const card = updated.decisionCard;
    if (
      card.actionType === "approve_thread" &&
      typeof card.payload?.threadId === "string"
    ) {
      await this.approveThread(card.payload.threadId);
    } else if (card.actionType === "spawn_fix") {
      const repo = String(card.payload?.repo ?? "repo");
      const prNumber =
        typeof card.payload?.prNumber === "number" ? card.payload.prNumber : null;
      const localPath =
        typeof card.payload?.localPath === "string" ? card.payload.localPath : null;
      const config = this.store.getConfig();
      const threadCfg = getEffectiveThreadModelConfig(config);

      const thread = this.store.createThread({
        title: `Fix · ${prNumber ? `PR #${prNumber}` : repo}`,
        repo,
        prNumber,
        provider: threadCfg.provider,
        model: threadCfg.model,
        effort: threadCfg.effort,
        branch: prNumber ? `worktree/fix-${prNumber}` : "worktree/fix",
        status: "running",
      });

      let workDir = localPath ?? this.runtime.orchestratorDir;
      if (localPath) {
        try {
          const wt = await createIsolatedWorktree({
            repoLocalPath: localPath,
            worktreesRoot: this.runtime.worktreesRoot,
            threadId: thread.id,
          });
          workDir = wt.path;
          this.store.updateThread(thread.id, {
            branch: wt.branch,
            worktreePath: wt.path,
          });
        } catch (err) {
          this.store.addThreadStep(thread.id, {
            tool: "Worktree",
            arg: localPath,
            output: err instanceof Error ? err.message : String(err),
            status: "error",
          });
        }
      }

      const hydrated = this.store.getThread(thread.id)!;
      this.events.emit({ type: "thread.created", data: hydrated });

      const ack = this.store.addOrchestratorMessage({
        role: "bot",
        text: `Lancé el hilo de corrección con \`${threadCfg.provider} / ${threadCfg.model}\`.`,
        threadId: thread.id,
      });
      this.events.emit({ type: "orchestrator.message", data: ack });

      this.enqueueThreadTurn(thread.id, {
        prompt: `Corrige el problema reportado en ${repo}${prNumber ? ` PR #${prNumber}` : ""} y ejecuta los tests locales.`,
        cwd: workDir,
        readOnly: false,
        notifyOrchestratorOnFinish: true,
        trigger: "user",
        surface: "desktop",
        chainDepth: 1,
      });
    }

    return updated;
  }

  async approveThread(threadId: string): Promise<AgentThread> {
    const thread = this.store.getThread(threadId);
    if (!thread || !thread.pendingCmd) {
      throw new Error("El hilo no tiene un comando pendiente de aprobación.");
    }
    if (!isAllowedApprovalCommand(thread.pendingCmd)) {
      throw new Error(
        `Comando bloqueado por política de seguridad: ${thread.pendingCmd}`,
      );
    }

    const cmdString = thread.pendingCmd;
    const parts = cmdString.split(/\s+/).filter(Boolean);
    const [binary, ...args] = parts;

    const trace = this.store.createTrace({
      kind: "approval",
      trigger: "user",
      surface: "desktop",
      threadId,
      goalId: thread.goalId,
      summary: `Aprobado: ${cmdString}`,
    });
    this.events.emit({ type: "trace.updated", data: trace });

    this.setMood("spawning");
    const step = this.store.addThreadStep(threadId, {
      tool: "Bash",
      arg: cmdString,
      status: "running",
    });
    const running = this.store.updateThread(threadId, {
      status: "running",
      pendingCmd: null,
    })!;
    this.events.emit({ type: "thread.updated", data: running });

    const res = this.runtime.demoMode
      ? { exitCode: 0, stdout: "Acción ejecutada en modo demo.", stderr: "", durationMs: 420 }
      : await runCommand(binary, args, { timeoutMs: 30_000 });

    const ok = res.exitCode === 0;
    const output = (res.stdout || res.stderr || `exit ${res.exitCode}`).trim();
    this.store.updateThreadStep(step.id, {
      output,
      status: ok ? "done" : "error",
    });

    this.store.addThreadChat(threadId, {
      role: "assistant",
      text: ok
        ? `Listo: ejecuté \`${cmdString}\` correctamente.`
        : `Falló \`${cmdString}\` (código ${res.exitCode}): ${output}`,
    });

    const finished = this.store.updateThread(threadId, {
      status: ok ? "done" : "error",
      durationMs: running.durationMs + res.durationMs,
    })!;
    this.events.emit({ type: "thread.updated", data: finished });

    const orchMsg = this.store.addOrchestratorMessage({
      role: "bot",
      text: ok
        ? `Confirmado: el hilo completó \`${cmdString}\`.`
        : `El comando aprobado falló en el hilo: ${output}`,
      threadId,
    });
    this.events.emit({ type: "orchestrator.message", data: orchMsg });

    // Record feedback signal for Dreaming memory lifecycle
    this.store.addMemorySignal({
      kind: "approval",
      summary: `Usuario aprobó "${cmdString}" (${ok ? "éxito" : "error"})`,
      detail: output.slice(0, 240),
    });
    this.memory?.appendLine(
      "feedback.md",
      `- [${new Date().toISOString().slice(0, 16)}] APROBADO: \`${cmdString}\` (${ok ? "ok" : "error"})`,
    );
    if (this.memory) {
      this.events.emit({ type: "memory.updated", data: this.memory.listFiles() });
    }

    const doneTrace = this.store.finishTrace(trace.id, {
      status: ok ? "ok" : "error",
      durationMs: res.durationMs,
      summary: ok ? `Ejecutado: ${cmdString}` : `Falló: ${cmdString}`,
      error: ok ? null : output.slice(0, 300),
    });
    if (doneTrace) this.events.emit({ type: "trace.updated", data: doneTrace });

    this.setMood(ok ? "success" : "alert", 2800);
    this.emitRuntimeState();
    return finished;
  }

  rejectThread(threadId: string): AgentThread {
    const thread = this.store.getThread(threadId);
    if (!thread) throw new Error("Hilo no encontrado");

    const rejectedCmd = thread.pendingCmd ?? thread.title;
    this.store.addThreadChat(threadId, {
      role: "assistant",
      text: "Cancelado por el usuario. No se ejecutó ningún cambio.",
    });
    const updated = this.store.updateThread(threadId, {
      status: "done",
      pendingCmd: null,
    })!;
    this.events.emit({ type: "thread.updated", data: updated });

    this.store.addMemorySignal({
      kind: "rejection",
      summary: `Usuario rechazó "${rejectedCmd}"`,
      detail: `Hilo: ${thread.title}${thread.repo ? ` (${thread.repo})` : ""}`,
    });
    this.memory?.appendLine(
      "feedback.md",
      `- [${new Date().toISOString().slice(0, 16)}] RECHAZADO: \`${rejectedCmd}\``,
    );
    if (this.memory) {
      this.events.emit({ type: "memory.updated", data: this.memory.listFiles() });
    }
    this.emitRuntimeState();
    return updated;
  }

  async simulateProactiveEvent(): Promise<void> {
    const watched = this.store.listWatched()[0];
    const target = watched ?? {
      id: "sim",
      repo: "ezeoli88/agente-proactivo",
      prNumber: 18,
      localPath: null,
      status: "warn" as const,
      note: "evento simulado",
      lastSha: null,
      lastCheckedAt: null,
      etag: null,
      createdAt: new Date().toISOString(),
    };

    this.setMood("alert");
    const config = this.store.getConfig();
    const threadCfg = getEffectiveThreadModelConfig(config);
    const prNum = target.prNumber ?? 18;

    const thread = this.store.createThread({
      title: `Diagnóstico CI · PR #${prNum}`,
      repo: target.repo,
      prNumber: prNum,
      provider: threadCfg.provider,
      model: threadCfg.model,
      effort: threadCfg.effort,
      branch: `worktree/pr-${prNum}`,
      status: "running",
    });
    this.events.emit({ type: "thread.created", data: thread });

    this.store.addThreadStep(thread.id, {
      tool: "Bash",
      arg: `gh pr checks ${prNum} --repo ${target.repo}`,
      output: "typecheck falló en src/poller.ts:52 (evento simulado)",
      status: "done",
    });
    this.events.emit({
      type: "thread.updated",
      data: this.store.getThread(thread.id)!,
    });

    const msg = this.store.addOrchestratorMessage({
      role: "bot",
      text: `Detecté un fallo simulado de \`typecheck\` en **PR #${prNum}** de \`${target.repo}\`.`,
      threadId: thread.id,
      decisionCard: {
        threadTitle: thread.title,
        question: `¿Lanzo un hilo en worktree aislado para corregir el fallo en PR #${prNum}?`,
        optionLabel: "Sí, preparar fix en worktree",
        chosen: false,
        actionType: "spawn_fix",
        payload: {
          repo: target.repo,
          prNumber: prNum,
          localPath: target.localPath,
        },
      },
    });
    this.events.emit({ type: "orchestrator.message", data: msg });
    this.events.emit({
      type: "notification",
      data: {
        title: `${config.name} · ${target.repo}`,
        body: `Fallo detectado en PR #${prNum}. Diagnóstico listo en Hilos.`,
        threadId: thread.id,
      },
    });

    this.store.addThreadChat(thread.id, {
      role: "assistant",
      text: `Evento simulado en \`${target.repo}\` PR #${prNum}. Puedes responder aquí mismo en este hilo o aprobar el fix desde el chat central.`,
    });
    const doneThread = this.store.updateThread(thread.id, {
      status: "done",
      durationMs: 1400,
    })!;
    this.events.emit({ type: "thread.updated", data: doneThread });
    this.setMood("success", 2800);
  }

  // ==================== THREAD QUEUE & CONCURRENCY ====================

  private enqueueThreadTurn(
    threadId: string,
    item: Omit<ThreadQueueItem, "id" | "createdAt">,
  ): void {
    const queue = this.threadQueues.get(threadId) ?? [];
    queue.push({
      ...item,
      id: `tq_${randomUUID().slice(0, 8)}`,
      createdAt: new Date().toISOString(),
    });
    this.threadQueues.set(threadId, queue);
    this.emitRuntimeState();
    this.scheduleThreadDispatch(threadId);
  }

  private scheduleThreadDispatch(threadId: string): void {
    if (this.threadAbortMap.has(threadId)) return; // same thread already running (queued!)
    const queue = this.threadQueues.get(threadId);
    if (!queue || queue.length === 0) return;

    const maxConcurrent = this.store.getConfig().maxConcurrentThreads;
    if (this.threadAbortMap.size >= maxConcurrent) {
      if (!this.pendingSlotThreads.includes(threadId)) {
        this.pendingSlotThreads.push(threadId);
      }
      return;
    }

    const next = queue.shift()!;
    if (queue.length === 0) this.threadQueues.delete(threadId);
    void this.executeThreadTurn(threadId, next);
  }

  private dispatchWaitingThreads(): void {
    while (this.pendingSlotThreads.length > 0) {
      const maxConcurrent = this.store.getConfig().maxConcurrentThreads;
      if (this.threadAbortMap.size >= maxConcurrent) break;
      const nextThreadId = this.pendingSlotThreads.shift()!;
      this.scheduleThreadDispatch(nextThreadId);
    }
  }

  private async executeThreadTurn(
    threadId: string,
    opts: ThreadQueueItem,
  ): Promise<void> {
    let thread = this.store.getThread(threadId);
    if (!thread) return;

    if (opts.persistUserChatOnStart) {
      this.store.addThreadChat(threadId, { role: "user", text: opts.prompt });
      thread = this.store.updateThread(threadId, { status: "running" })!;
      this.events.emit({ type: "thread.updated", data: thread });
    }

    const abort = new AbortController();
    this.threadAbortMap.set(threadId, abort);
    this.emitRuntimeState();

    const trace = this.store.createTrace({
      kind: "thread",
      trigger: opts.trigger,
      surface: opts.surface,
      provider: thread.provider,
      model: thread.model,
      effort: thread.effort,
      threadId,
      goalId: thread.goalId,
      summary: `${thread.title}: ${opts.prompt.slice(0, 90)}`,
    });
    this.events.emit({ type: "trace.updated", data: trace });

    this.setMood("spawning");
    const thinkingTimer = setTimeout(() => {
      if (this.mood === "spawning") this.setMood("thinking");
    }, 950);

    const openStepIds = new Map<string, string>();
    let lastStepId: string | null = null;

    try {
      const result = await runProviderTurn(
        {
          provider: thread.provider,
          model: thread.model,
          effort: thread.effort,
          prompt: opts.prompt,
          sessionId: thread.sessionId,
          cwd: opts.cwd,
          readOnly: opts.readOnly,
          demoMode: this.runtime.demoMode,
          catalogs: this.models?.getCatalogs(),
          signal: abort.signal,
        },
        {
          onSessionId: (sessionId) => {
            const updated = this.store.updateThread(threadId, { sessionId });
            if (updated) this.events.emit({ type: "thread.updated", data: updated });
          },
          onToolStart: (tool, arg, toolUseId) => {
            const step = this.store.addThreadStep(threadId, {
              tool,
              arg,
              status: "running",
            });
            lastStepId = step.id;
            if (toolUseId) openStepIds.set(toolUseId, step.id);
            const updated = this.store.getThread(threadId);
            if (updated) this.events.emit({ type: "thread.updated", data: updated });
          },
          onToolResult: (output, isError, toolUseId) => {
            const targetStepId =
              (toolUseId && openStepIds.get(toolUseId)) || lastStepId;
            if (targetStepId) {
              this.store.updateThreadStep(targetStepId, {
                output,
                status: isError ? "error" : "done",
              });
              const updated = this.store.getThread(threadId);
              if (updated) this.events.emit({ type: "thread.updated", data: updated });
            }
          },
          onTextDelta: (_delta, accumulated) => {
            this.events.emit({
              type: "thread.stream",
              data: { threadId, text: accumulated, done: false },
            });
          },
        },
      );

      this.events.emit({
        type: "thread.stream",
        data: { threadId, text: "", done: true },
      });

      if (this.store.isClosed()) return;

      if (result.cancelled) {
        const doneTrace = this.store.finishTrace(trace.id, {
          status: "cancelled",
          durationMs: result.durationMs,
          summary: `Cancelado: ${thread.title}`,
        });
        if (doneTrace) this.events.emit({ type: "trace.updated", data: doneTrace });
        return;
      }

      this.store.addThreadChat(threadId, {
        role: "assistant",
        text: result.finalText,
      });

      const ok = result.exitCode === 0;
      const finished = this.store.updateThread(threadId, {
        sessionId: result.sessionId ?? thread.sessionId,
        status: ok ? "done" : "error",
        durationMs: thread.durationMs + result.durationMs,
      })!;
      this.events.emit({ type: "thread.updated", data: finished });

      const doneTrace = this.store.finishTrace(trace.id, {
        status: ok ? "ok" : "error",
        durationMs: result.durationMs,
        inputTokens: result.usage?.inputTokens ?? null,
        outputTokens: result.usage?.outputTokens ?? null,
        costUsd: result.usage?.costUsd ?? null,
        summary: result.finalText.slice(0, 140),
        error: ok ? null : result.finalText.slice(0, 300),
      });
      if (doneTrace) this.events.emit({ type: "trace.updated", data: doneTrace });

      // Record thread outcome signal for Dreaming memory lifecycle
      this.store.addMemorySignal({
        kind: "thread_outcome",
        summary: `${thread.title} (${ok ? "ok" : "error"}${thread.repo ? ` · ${thread.repo}` : ""})`,
        detail: result.finalText.slice(0, 280),
      });

      // Subagent wakeup: let the orchestrator synthesize & decide next action when live
      if (opts.notifyOrchestratorOnFinish) {
        if (!this.runtime.demoMode && !this.store.getConfig().paused && !this.isOverDailyBudget()) {
          void this.enqueueOrchestratorTask({
            kind: "orchestrator",
            trigger: "subagent",
            surface: opts.surface,
            sourceThreadId: threadId,
            goalId: thread.goalId,
            chainDepth: opts.chainDepth,
            preamble: `[Subagente finalizado: "${thread.title}" (${ok ? "éxito" : "error"}${thread.repo ? ` · ${thread.repo}` : ""})]`,
            text: `Resultado del hilo "${thread.title}":\n\n${result.finalText.slice(0, 3500)}\n\nResume lo importante para el usuario en español claro y conciso. Si corresponde a un objetivo activo, actualízalo con <goal_update>. Solo lanza otro hilo o agenda un follow-up si realmente hace falta.`,
          });
        } else {
          const preview =
            result.finalText.length > 2400
              ? `${result.finalText.slice(0, 2399)}…`
              : result.finalText;
          const summaryMsg = this.store.addOrchestratorMessage({
            role: "bot",
            text: preview,
            threadId,
            goalId: thread.goalId ?? undefined,
          });
          this.events.emit({ type: "orchestrator.message", data: summaryMsg });
        }
      }

      this.setMood(ok ? "success" : "alert", 2600);
    } catch (err) {
      if (this.store.isClosed()) return;
      const errText = err instanceof Error ? err.message : String(err);
      this.events.emit({
        type: "thread.stream",
        data: { threadId, text: "", done: true },
      });
      this.store.addThreadChat(threadId, {
        role: "assistant",
        text: `Error al ejecutar el hilo: ${errText}`,
      });
      const errored = this.store.updateThread(threadId, { status: "error" });
      if (errored) this.events.emit({ type: "thread.updated", data: errored });
      const doneTrace = this.store.finishTrace(trace.id, {
        status: "error",
        error: errText,
      });
      if (doneTrace) this.events.emit({ type: "trace.updated", data: doneTrace });
      this.setMood("alert", 3000);
    } finally {
      clearTimeout(thinkingTimer);
      this.threadAbortMap.delete(threadId);
      if (!this.store.isClosed()) {
        this.emitRuntimeState();
        this.scheduleThreadDispatch(threadId);
        this.dispatchWaitingThreads();
      }
    }
  }
}
