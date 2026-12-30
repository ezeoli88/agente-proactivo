import type {
  MemoryFileName,
  TraceTrigger,
} from "@agente-proactivo/shared";
import type { DaemonRuntimeConfig } from "../config";
import type { Store } from "../db";
import type { EventHub } from "../events";
import type { ModelRegistry } from "../runner/models";
import { runProviderTurn } from "../runner/providers";
import { isMemoryFileName, type MemoryStore } from "./store";

const MEMORY_UPDATE_RE =
  /<memory_update\s+file=["']([^"']+)["']\s*>([\s\S]*?)<\/memory_update>/gi;

/**
 * Parses `<memory_update file="projects.md">...</memory_update>` directives
 * emitted during a Dreaming consolidation cycle.
 */
export function parseMemoryUpdates(
  rawText: string,
): Array<{ file: MemoryFileName; content: string }> {
  const updates: Array<{ file: MemoryFileName; content: string }> = [];
  let match: RegExpExecArray | null;
  MEMORY_UPDATE_RE.lastIndex = 0;

  while ((match = MEMORY_UPDATE_RE.exec(rawText)) !== null) {
    const file = match[1].trim();
    const content = match[2].trim();
    if (!isMemoryFileName(file) || !content) continue;
    updates.push({ file, content });
  }
  return updates;
}

export interface DreamResult {
  updatedFiles: MemoryFileName[];
  processedSignals: number;
  skipped: boolean;
  summary: string;
}

export class DreamingEngine {
  private active = false;

  constructor(
    private readonly store: Store,
    private readonly memory: MemoryStore,
    private readonly events: EventHub,
    private readonly runtime: DaemonRuntimeConfig,
    private readonly models: ModelRegistry,
    private readonly onStateChanged?: () => void,
  ) {}

  isRunning(): boolean {
    return this.active;
  }

  async runDream(opts: {
    trigger?: TraceTrigger;
    force?: boolean;
  } = {}): Promise<DreamResult> {
    if (this.active) {
      return {
        updatedFiles: [],
        processedSignals: 0,
        skipped: true,
        summary: "Dreaming ya está en ejecución.",
      };
    }

    const signals = this.store.listUnprocessedMemorySignals(40);
    if (!opts.force && signals.length === 0) {
      return {
        updatedFiles: [],
        processedSignals: 0,
        skipped: true,
        summary: "Sin señales nuevas para consolidar.",
      };
    }

    this.active = true;
    this.onStateChanged?.();

    const config = this.store.getConfig();
    const trace = this.store.createTrace({
      kind: "dreaming",
      trigger: opts.trigger ?? "schedule",
      surface: "system",
      provider: config.provider,
      model: config.model,
      effort: config.effort,
      summary: `Consolidando ${signals.length} señales en memoria`,
    });
    this.events.emit({ type: "trace.updated", data: trace });

    const startedAt = Date.now();
    try {
      let updatedFiles: MemoryFileName[] = [];

      if (this.runtime.demoMode) {
        if (signals.length > 0) {
          const dateTag = new Date().toISOString().slice(0, 10);
          const bullets = signals
            .map((s) => `- [${dateTag} · ${s.kind}] ${s.summary}`)
            .join("\n");
          const curProjects = this.memory.readFile("projects.md").content.trimEnd();
          this.memory.writeFile(
            "projects.md",
            `${curProjects}\n\n## Consolidación ${dateTag}\n${bullets}\n`,
          );
          updatedFiles = ["projects.md"];
        }
      } else {
        const currentFiles = this.memory.listFiles();
        const goals = this.store.listGoals().filter((g) => g.status === "active");
        const openTasks = this.store
          .listTasks()
          .filter((t) => t.status === "open")
          .slice(0, 15);
        const prompt = [
          "Eres el proceso nocturno de consolidación de memoria (Dreaming) de un agente persistente personal y técnico.",
          "Revisa los archivos de memoria actuales, los objetivos activos (personales y de desarrollo), los pendientes abiertos y las señales recientes.",
          "Reglas:",
          "- Actualiza SOLO lo que aporte conocimiento duradero y útil (personas clave, rutinas, preferencias de agenda/mail, convenciones del usuario, arquitectura o patrones de repos).",
          "- Preserva la información válida previa y elimina duplicados o detalles efímeros.",
          "- Emite cero o más bloques con el contenido COMPLETO actualizado de cada archivo que deba cambiar:",
          '<memory_update file="personal.md">...contenido markdown completo...</memory_update>',
          "Archivos permitidos: AGENTS.md, personal.md, routines.md, projects.md, preferences.md.",
          "",
          "## Memoria actual",
          ...currentFiles
            .filter((f) => f.name !== "feedback.md")
            .map((f) => `### ${f.name}\n${f.content.trim()}`),
          "",
          "## Objetivos activos",
          goals.length === 0
            ? "Ninguno."
            : goals
                .map(
                  (g) =>
                    `- [${g.domain}] ${g.title} (${g.repo ?? "general"}): ${g.progressNote || g.description}`,
                )
                .join("\n"),
          "",
          "## Inbox de pendientes abiertos",
          openTasks.length === 0
            ? "Ninguno."
            : openTasks
                .map(
                  (t) =>
                    `- [${t.domain}${t.priority === "high" ? " · alta" : ""}] ${t.title}${t.dueAt ? ` (vence ${t.dueAt.slice(0, 16)})` : ""}`,
                )
                .join("\n"),
          "",
          "## Señales recientes por consolidar",
          signals.length === 0
            ? "Sin señales nuevas (revisión manual para limpiar/organizar memoria)."
            : signals
                .map(
                  (s) =>
                    `- [${s.createdAt.slice(0, 16)} · ${s.kind}] ${s.summary}${s.detail ? ` — ${s.detail}` : ""}`,
                )
                .join("\n"),
        ].join("\n");

        const res = await runProviderTurn({
          provider: config.provider,
          model: config.model,
          effort: "low",
          prompt,
          cwd: this.runtime.orchestratorDir,
          readOnly: true,
          orchestratorMode: true,
          systemPrompt:
            "Consolidas memoria persistente en archivos Markdown limpios y concisos en español. Usa bloques <memory_update file=\"...\">...</memory_update> solo cuando haya mejoras reales.",
          demoMode: false,
          catalogs: this.models.getCatalogs(),
        });

        const parsedUpdates = parseMemoryUpdates(res.finalText);
        for (const upd of parsedUpdates) {
          this.memory.writeFile(upd.file, upd.content);
          if (!updatedFiles.includes(upd.file)) {
            updatedFiles.push(upd.file);
          }
        }

        const finishedTrace = this.store.finishTrace(trace.id, {
          status: res.exitCode === 0 ? "ok" : "error",
          durationMs: Date.now() - startedAt,
          inputTokens: res.usage?.inputTokens ?? null,
          outputTokens: res.usage?.outputTokens ?? null,
          costUsd: res.usage?.costUsd ?? null,
          summary:
            updatedFiles.length > 0
              ? `Memoria actualizada: ${updatedFiles.join(", ")} (${signals.length} señales)`
              : `Sin cambios necesarios (${signals.length} señales revisadas)`,
          error: res.exitCode !== 0 ? res.finalText.slice(0, 300) : null,
        });
        if (finishedTrace) {
          this.events.emit({ type: "trace.updated", data: finishedTrace });
        }

        if (res.exitCode === 0) {
          this.store.markMemorySignalsProcessed(signals.map((s) => s.id));
          if (updatedFiles.length > 0) {
            this.events.emit({
              type: "memory.updated",
              data: this.memory.listFiles(),
            });
          }
        }

        return {
          updatedFiles,
          processedSignals: res.exitCode === 0 ? signals.length : 0,
          skipped: false,
          summary:
            updatedFiles.length > 0
              ? `Se consolidaron ${signals.length} señales en ${updatedFiles.join(", ")}.`
              : `Se revisaron ${signals.length} señales sin cambios pendientes.`,
        };
      }

      this.store.markMemorySignalsProcessed(signals.map((s) => s.id));
      const finished = this.store.finishTrace(trace.id, {
        status: "ok",
        durationMs: Date.now() - startedAt,
        summary:
          updatedFiles.length > 0
            ? `Memoria consolidada: ${updatedFiles.join(", ")} (${signals.length} señales)`
            : `Sin cambios (${signals.length} señales)`,
      });
      if (finished) this.events.emit({ type: "trace.updated", data: finished });
      if (updatedFiles.length > 0) {
        this.events.emit({
          type: "memory.updated",
          data: this.memory.listFiles(),
        });
      }

      return {
        updatedFiles,
        processedSignals: signals.length,
        skipped: false,
        summary:
          updatedFiles.length > 0
            ? `Memoria consolidada en ${updatedFiles.join(", ")}.`
            : "Sin cambios en memoria.",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const finished = this.store.finishTrace(trace.id, {
        status: "error",
        durationMs: Date.now() - startedAt,
        error: msg,
      });
      if (finished) this.events.emit({ type: "trace.updated", data: finished });
      return {
        updatedFiles: [],
        processedSignals: 0,
        skipped: false,
        summary: `Error en Dreaming: ${msg}`,
      };
    } finally {
      this.active = false;
      this.onStateChanged?.();
    }
  }
}
