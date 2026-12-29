import type {
  AgentThread,
  BotMood,
  EffortLevel,
  OrchestratorMessage,
  ProviderId,
} from "@agente-proactivo/shared";
import type { DaemonRuntimeConfig } from "./config";
import type { Store } from "./db";
import type { EventHub } from "./events";
import type { DetectedPrChange } from "./github/poller";
import { runProviderTurn } from "./runner/providers";
import { runCommand } from "./runner/spawn";
import { createIsolatedWorktree } from "./runner/worktree";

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

export class Orchestrator {
  private mood: BotMood = "idle";
  private moodResetTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: Store,
    private readonly events: EventHub,
    private readonly runtime: DaemonRuntimeConfig,
  ) {}

  getMood(): BotMood {
    return this.store.getConfig().paused ? "paused" : this.mood;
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

  /**
   * Handles a message sent to the central Orchestrator chat:
   * records the user message, spawns a dedicated worker thread using the
   * orchestrator's current provider/model/effort, and reports back when done.
   */
  async handleOrchestratorMessage(text: string): Promise<{
    userMessage: OrchestratorMessage;
    ackMessage: OrchestratorMessage;
    thread: AgentThread;
  }> {
    const config = this.store.getConfig();
    const userMessage = this.store.addOrchestratorMessage({
      role: "user",
      text,
    });
    this.events.emit({ type: "orchestrator.message", data: userMessage });

    const watched = this.store.listWatched();
    const matchedTarget = watched.find(
      (w) =>
        text.toLowerCase().includes(w.repo.toLowerCase()) ||
        (w.prNumber !== null && text.includes(`#${w.prNumber}`)),
    );

    const threadTitle =
      text.length > 36 ? `${text.slice(0, 35).trim()}…` : text;
    const thread = this.store.createThread({
      title: threadTitle,
      repo: matchedTarget?.repo ?? watched[0]?.repo ?? null,
      prNumber: matchedTarget?.prNumber ?? watched[0]?.prNumber ?? null,
      provider: config.provider,
      model: config.model,
      effort: config.effort,
      branch: matchedTarget?.prNumber
        ? `pr-${matchedTarget.prNumber}`
        : "local",
      status: "running",
    });

    this.events.emit({ type: "thread.created", data: thread });

    const ackMessage = this.store.addOrchestratorMessage({
      role: "bot",
      text: `Delego esto a un hilo con \`${config.provider} / ${config.model}\` (${config.effort}). Puedes abrirlo con **Ver** en el panel derecho.`,
      threadId: thread.id,
    });
    this.events.emit({ type: "orchestrator.message", data: ackMessage });

    // Execute worker asynchronously so the HTTP response returns immediately
    void this.executeThreadTurn(thread.id, text, {
      cwd: matchedTarget?.localPath ?? undefined,
      readOnly: true,
      notifyOrchestratorOnFinish: true,
    });

    return { userMessage, ackMessage, thread };
  }

  /**
   * Sends a follow-up chat message directly inside an existing thread,
   * resuming its CLI session (`--resume <sessionId>`) in the right panel.
   */
  async handleThreadMessage(
    threadId: string,
    text: string,
    override?: { provider?: ProviderId; model?: string; effort?: EffortLevel },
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

    this.store.addThreadChat(threadId, { role: "user", text });
    thread = this.store.updateThread(threadId, { status: "running" })!;
    this.events.emit({ type: "thread.updated", data: thread });

    void this.executeThreadTurn(threadId, text, {
      cwd: thread.worktreePath ?? undefined,
      readOnly: false,
      notifyOrchestratorOnFinish: false,
    });

    return thread;
  }

  /**
   * Creates a blank interactive thread directly from the right panel '+' button.
   */
  createManualThread(title?: string): AgentThread {
    const config = this.store.getConfig();
    const thread = this.store.createThread({
      title: title?.trim() || `Hilo manual · ${config.provider}`,
      provider: config.provider,
      model: config.model,
      effort: config.effort,
      branch: "local",
      status: "running",
    });
    this.store.addThreadChat(thread.id, {
      role: "assistant",
      text: `Hilo listo con \`${config.provider} / ${config.model}\`. Escribe abajo para lanzar la primera instrucción.`,
    });
    const hydrated = this.store.getThread(thread.id)!;
    this.events.emit({ type: "thread.created", data: hydrated });
    return hydrated;
  }

  /**
   * Triggered proactively by GitHubPoller when a real delta is detected on a PR.
   */
  async handleGitHubChange(change: DetectedPrChange): Promise<void> {
    const config = this.store.getConfig();
    this.setMood("alert");

    if (change.kind === "ready_to_merge") {
      const mergeCmd = `gh pr merge ${change.snapshot.number} --repo ${change.target.repo} --squash --delete-branch`;
      const thread = this.store.createThread({
        title: `Squash merge · PR #${change.snapshot.number}`,
        repo: change.target.repo,
        prNumber: change.snapshot.number,
        provider: config.provider,
        model: config.model,
        effort: "low",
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

    // Diagnostic read-only thread for CI failures / reviews / new commits
    const thread = this.store.createThread({
      title:
        change.kind === "ci_failed"
          ? `Diagnóstico CI · PR #${change.snapshot.number}`
          : change.kind === "changes_requested" || change.kind === "new_comments"
            ? `Review · PR #${change.snapshot.number}`
            : `Diff commit · PR #${change.snapshot.number}`,
      repo: change.target.repo,
      prNumber: change.snapshot.number,
      provider: config.provider,
      model: config.model,
      effort: config.effort,
      branch: change.snapshot.headRefName,
      status: "running",
    });

    this.events.emit({ type: "thread.created", data: thread });

    const orchMsg = this.store.addOrchestratorMessage({
      role: "bot",
      text: `${change.summary} Abrí un hilo de diagnóstico automático en solo lectura.`,
      threadId: thread.id,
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

    void this.executeThreadTurn(thread.id, diagnosticPrompt, {
      cwd: change.target.localPath ?? undefined,
      readOnly: true,
      notifyOrchestratorOnFinish: true,
    });
  }

  /**
   * Executes a decision card option clicked by the user in the orchestrator chat.
   */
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

      const thread = this.store.createThread({
        title: `Fix · ${prNumber ? `PR #${prNumber}` : repo}`,
        repo,
        prNumber,
        provider: config.provider,
        model: config.model,
        effort: config.effort,
        branch: prNumber ? `worktree/fix-${prNumber}` : "worktree/fix",
        status: "running",
      });

      // Optionally isolate in a git worktree when local repo path is configured
      let workDir = localPath ?? undefined;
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
        text: `Lancé el hilo de corrección con \`${config.provider} / ${config.model}\`.`,
        threadId: thread.id,
      });
      this.events.emit({ type: "orchestrator.message", data: ack });

      void this.executeThreadTurn(
        thread.id,
        `Corrige el problema reportado en ${repo}${prNumber ? ` PR #${prNumber}` : ""} y ejecuta los tests locales.`,
        { cwd: workDir, readOnly: false, notifyOrchestratorOnFinish: true },
      );
    }

    return updated;
  }

  /**
   * Executes an approval-gated command (only if it matches the strict allowlist).
   */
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

    this.setMood(ok ? "success" : "alert", 2800);
    return finished;
  }

  rejectThread(threadId: string): AgentThread {
    const thread = this.store.getThread(threadId);
    if (!thread) throw new Error("Hilo no encontrado");

    this.store.addThreadChat(threadId, {
      role: "assistant",
      text: "Cancelado por el usuario. No se ejecutó ningún cambio.",
    });
    const updated = this.store.updateThread(threadId, {
      status: "done",
      pendingCmd: null,
    })!;
    this.events.emit({ type: "thread.updated", data: updated });
    return updated;
  }

  /**
   * Simulates a proactive GitHub PR event so the user can preview the full
   * animated workflow (sphere alert -> spawn -> right-panel thread -> notification).
   */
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
    const prNum = target.prNumber ?? 18;

    const thread = this.store.createThread({
      title: `Diagnóstico CI · PR #${prNum}`,
      repo: target.repo,
      prNumber: prNum,
      provider: config.provider,
      model: config.model,
      effort: config.effort,
      branch: `worktree/pr-${prNum}`,
      status: "running",
    });
    this.events.emit({ type: "thread.created", data: thread });

    const step1 = this.store.addThreadStep(thread.id, {
      tool: "Bash",
      arg: `gh pr checks ${prNum} --repo ${target.repo}`,
      output: "typecheck falló en src/poller.ts:52 (evento simulado)",
      status: "done",
    });
    void step1;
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

  private async executeThreadTurn(
    threadId: string,
    prompt: string,
    opts: {
      cwd?: string;
      readOnly: boolean;
      notifyOrchestratorOnFinish: boolean;
    },
  ): Promise<void> {
    const thread = this.store.getThread(threadId);
    if (!thread) return;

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
          prompt,
          sessionId: thread.sessionId,
          cwd: opts.cwd,
          readOnly: opts.readOnly,
          demoMode: this.runtime.demoMode,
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
        },
      );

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

      if (opts.notifyOrchestratorOnFinish) {
        const preview =
          result.finalText.length > 260
            ? `${result.finalText.slice(0, 259)}…`
            : result.finalText;
        const summaryMsg = this.store.addOrchestratorMessage({
          role: "bot",
          text: preview,
          threadId,
        });
        this.events.emit({ type: "orchestrator.message", data: summaryMsg });
      }

      this.setMood(ok ? "success" : "alert", 2600);
    } catch (err) {
      const errText = err instanceof Error ? err.message : String(err);
      this.store.addThreadChat(threadId, {
        role: "assistant",
        text: `Error al ejecutar el hilo: ${errText}`,
      });
      const errored = this.store.updateThread(threadId, { status: "error" });
      if (errored) this.events.emit({ type: "thread.updated", data: errored });
      this.setMood("alert", 3000);
    } finally {
      clearTimeout(thinkingTimer);
    }
  }
}
