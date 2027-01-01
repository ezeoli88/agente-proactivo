import {
  PROVIDERS,
  resolveCliModelInvocation,
  type EffortLevel,
  type ModelCatalogMap,
  type ProviderId,
} from "@agente-proactivo/shared";
import { streamCommandLines } from "./spawn";

export interface ProviderRunInput {
  provider: ProviderId;
  model: string;
  effort: EffortLevel;
  prompt: string;
  sessionId?: string | null;
  cwd?: string;
  readOnly?: boolean;
  orchestratorMode?: boolean;
  systemPrompt?: string;
  agyMcpAllowRules?: string[];
  demoMode?: boolean;
  demoResult?: string;
  mission?: boolean;
  catalogs?: Partial<ModelCatalogMap>;
  signal?: AbortSignal;
}

export interface ProviderUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}

export interface ParsedCliEvent {
  type:
    | "session"
    | "tool_start"
    | "tool_result"
    | "assistant_delta"
    | "assistant_text"
    | "usage";
  sessionId?: string;
  toolUseId?: string;
  tool?: string;
  arg?: string;
  output?: string;
  text?: string;
  isError?: boolean;
  usage?: ProviderUsage;
}

export interface ProviderRunCallbacks {
  onSessionId?: (sessionId: string) => void;
  onToolStart?: (tool: string, arg: string, toolUseId?: string) => void;
  onToolResult?: (output: string, isError: boolean, toolUseId?: string) => void;
  onTextDelta?: (delta: string, accumulated: string) => void;
  onAssistantText?: (text: string) => void;
}

export interface ProviderRunResult {
  sessionId: string | null;
  finalText: string;
  exitCode: number;
  durationMs: number;
  usedFallback: boolean;
  cancelled?: boolean;
  usage?: ProviderUsage;
}

/**
 * Builds the CLI binary and argument vector for each supported local AI CLI.
 */
export function buildProviderCommand(input: ProviderRunInput): {
  binary: string;
  args: string[];
  stdin?: string;
} {
  const spec = PROVIDERS[input.provider];
  const { modelArg, effortArg } = resolveCliModelInvocation(
    input.provider,
    input.model,
    input.effort,
    input.catalogs,
  );

  if (input.provider === "claude") {
    const args = [
      "-p",
      input.prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--model",
      modelArg,
    ];
    if (effortArg) {
      args.push("--effort", effortArg);
    }
    if (input.orchestratorMode) {
      args.push("--safe-mode", "--tools", "");
      if (input.systemPrompt && !input.sessionId) {
        args.push("--system-prompt", input.systemPrompt);
      }
    } else if (input.readOnly) {
      args.push("--permission-mode", "plan");
    }
    if (input.sessionId) {
      args.push("--resume", input.sessionId);
    }
    return { binary: spec.binary, args };
  }

  if (input.provider === "codex") {
    if (input.sessionId) {
      const args = ["exec", "resume", "--json", "-m", modelArg];
      if (effortArg) {
        args.push("-c", `model_reasoning_effort=${effortArg}`);
      }
      args.push("--skip-git-repo-check", input.sessionId, input.prompt);
      return { binary: spec.binary, args };
    }
    const args = ["exec", "--json", "-m", modelArg];
    if (effortArg) {
      args.push("-c", `model_reasoning_effort=${effortArg}`);
    }
    if (input.readOnly || input.orchestratorMode) {
      args.push("--sandbox", "read-only");
    } else if (input.mission) {
      args.push("--sandbox", "workspace-write");
    }
    // Keep structured, multi-line mission reports out of Windows .cmd command lines.
    if (input.mission) {
      args.push("--skip-git-repo-check", "-");
      return { binary: spec.binary, args, stdin: input.prompt };
    }
    args.push("--skip-git-repo-check", input.prompt);
    return { binary: spec.binary, args };
  }

  if (input.provider === "agy") {
    const args = [
      "-p",
      input.prompt,
      "--output-format",
      "stream-json",
      "--model",
      modelArg,
    ];
    if (effortArg) {
      args.push("--effort", effortArg);
    }
    if (input.orchestratorMode) {
      args.push("--mode", "plan", "--disable-slash-commands");
    } else if (input.readOnly) {
      args.push("--mode", "plan");
    }
    if (input.agyMcpAllowRules && input.agyMcpAllowRules.length > 0) {
      args.push(
        "--settings",
        JSON.stringify({ permissions: { allow: input.agyMcpAllowRules } }),
      );
    }
    if (input.sessionId) {
      args.push("--conversation", input.sessionId);
    }
    return { binary: spec.binary, args };
  }

  // opencode
  const args = ["run", "--format", "json", "-m", modelArg];
  if (input.mission) return { binary: spec.binary, args, stdin: input.prompt };
  if (input.sessionId) {
    args.push("--session", input.sessionId);
  }
  args.push(input.prompt);
  return { binary: spec.binary, args };
}

/**
 * Parses NDJSON streaming lines emitted by Claude Code, Antigravity CLI (agy),
 * Codex CLI, or OpenCode into normalized thread step & assistant text events.
 */
export function parseStreamLine(
  provider: ProviderId,
  rawLine: string,
): ParsedCliEvent[] {
  const trimmed = rawLine.trim();
  if (!trimmed) return [];

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return [];
  }

  const events: ParsedCliEvent[] = [];

  // Capture session/conversation ID from init / thread / result events
  const nestedStep =
    payload.step_update && typeof payload.step_update === "object"
      ? (payload.step_update as Record<string, unknown>)
      : undefined;
  const nestedResult =
    payload.result && typeof payload.result === "object"
      ? (payload.result as Record<string, unknown>)
      : undefined;
  const sessionId =
    (typeof payload.session_id === "string" && payload.session_id) ||
    (typeof payload.thread_id === "string" && payload.thread_id) ||
    (typeof payload.conversation_id === "string" && payload.conversation_id) ||
    (typeof nestedStep?.conversation_id === "string" && nestedStep.conversation_id) ||
    (typeof nestedResult?.conversation_id === "string" && nestedResult.conversation_id) ||
    undefined;
  if (sessionId) {
    events.push({ type: "session", sessionId });
  }

  // Antigravity CLI (agy) stream-json format
  if (provider === "agy") {
    if (payload.event === "step_update" && nestedStep) {
      if (nestedStep.step_type === "tool") {
        const toolInfo =
          nestedStep.tool_info && typeof nestedStep.tool_info === "object"
            ? (nestedStep.tool_info as Record<string, unknown>)
            : undefined;
        const toolName = String(
          nestedStep.tool_name ?? toolInfo?.name ?? "Tool",
        );
        const params =
          toolInfo?.parameters && typeof toolInfo.parameters === "object"
            ? (toolInfo.parameters as Record<string, unknown>)
            : {};
        const toolUseId =
          typeof nestedStep.step_index === "number"
            ? `agy_step_${nestedStep.step_index}`
            : undefined;
        const arg = summarizeToolInput(toolName, params);

        if (nestedStep.state === "ACTIVE") {
          events.push({ type: "tool_start", toolUseId, tool: toolName, arg });
        } else if (nestedStep.state === "DONE") {
          events.push({ type: "tool_start", toolUseId, tool: toolName, arg });
          const errObj =
            toolInfo?.error && typeof toolInfo.error === "object"
              ? (toolInfo.error as Record<string, unknown>)
              : undefined;
          const rawOut =
            typeof toolInfo?.output === "string"
              ? toolInfo.output
              : errObj?.message
                ? String(errObj.message)
                : toolInfo?.output !== undefined
                  ? JSON.stringify(toolInfo.output)
                  : "";
          events.push({
            type: "tool_result",
            toolUseId,
            output: truncateText(rawOut, 400),
            isError: Boolean(errObj),
          });
        }
      } else if (
        nestedStep.step_type === "agent_response" &&
        typeof nestedStep.text_delta === "string" &&
        nestedStep.text_delta.length > 0
      ) {
        events.push({
          type: "assistant_delta",
          text: nestedStep.text_delta,
        });
      }
    } else if (payload.event === "result" && nestedResult) {
      if (nestedResult.usage && typeof nestedResult.usage === "object") {
        const u = nestedResult.usage as Record<string, unknown>;
        events.push({
          type: "usage",
          usage: {
            inputTokens:
              typeof u.input_tokens === "number" ? u.input_tokens : null,
            outputTokens:
              typeof u.output_tokens === "number" ? u.output_tokens : null,
            costUsd: null,
          },
        });
      }
      if (typeof nestedResult.response === "string" && nestedResult.response.trim()) {
        events.push({
          type: "assistant_text",
          text: nestedResult.response.trim(),
        });
      } else if (typeof nestedResult.error === "string" && nestedResult.error.trim()) {
        events.push({
          type: "assistant_text",
          text: nestedResult.error.trim(),
        });
      }
    }
    return events;
  }

  // Claude Code stream-json format
  if (provider === "claude") {
    if (payload.type === "stream_event" && payload.event && typeof payload.event === "object") {
      const ev = payload.event as Record<string, unknown>;
      if (
        ev.type === "content_block_delta" &&
        ev.delta &&
        typeof ev.delta === "object"
      ) {
        const delta = ev.delta as Record<string, unknown>;
        if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text.length > 0) {
          events.push({ type: "assistant_delta", text: delta.text });
        }
      }
    } else if (payload.type === "assistant" && payload.message && typeof payload.message === "object") {
      const msg = payload.message as { content?: unknown[] };
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "tool_use") {
            const name = String(b.name ?? "Tool");
            const inputObj = (b.input ?? {}) as Record<string, unknown>;
            const arg = summarizeToolInput(name, inputObj);
            events.push({
              type: "tool_start",
              toolUseId: typeof b.id === "string" ? b.id : undefined,
              tool: name,
              arg,
            });
          } else if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
            events.push({ type: "assistant_text", text: b.text.trim() });
          }
        }
      }
    } else if (payload.type === "user" && payload.message && typeof payload.message === "object") {
      const msg = payload.message as { content?: unknown[] };
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "tool_result") {
            const text =
              typeof b.content === "string"
                ? b.content
                : JSON.stringify(b.content ?? "");
            events.push({
              type: "tool_result",
              toolUseId: typeof b.tool_use_id === "string" ? b.tool_use_id : undefined,
              output: truncateText(text, 400),
              isError: Boolean(b.is_error),
            });
          }
        }
      }
    } else if (payload.type === "result") {
      if (payload.usage && typeof payload.usage === "object") {
        const u = payload.usage as Record<string, unknown>;
        const baseIn = typeof u.input_tokens === "number" ? u.input_tokens : 0;
        const cacheRead =
          typeof u.cache_read_input_tokens === "number"
            ? u.cache_read_input_tokens
            : 0;
        const cacheCreate =
          typeof u.cache_creation_input_tokens === "number"
            ? u.cache_creation_input_tokens
            : 0;
        const totalIn = baseIn + cacheRead + cacheCreate;
        const outTok =
          typeof u.output_tokens === "number" ? u.output_tokens : null;
        const costUsd =
          typeof payload.total_cost_usd === "number"
            ? payload.total_cost_usd
            : null;
        events.push({
          type: "usage",
          usage: {
            inputTokens: totalIn > 0 ? totalIn : null,
            outputTokens: outTok,
            costUsd,
          },
        });
      }
      if (typeof payload.result === "string" && payload.result.trim()) {
        events.push({ type: "assistant_text", text: payload.result.trim() });
      }
    }
    return events;
  }

  // Generic JSON event parsing for Codex / OpenCode
  if (
    (payload.type === "item.delta" ||
      payload.type === "agent_message_delta" ||
      payload.type === "response.output_text.delta") &&
    typeof payload.delta === "string" &&
    payload.delta.length > 0
  ) {
    events.push({ type: "assistant_delta", text: payload.delta });
  } else if (payload.type === "turn.completed" && payload.usage && typeof payload.usage === "object") {
    const u = payload.usage as Record<string, unknown>;
    events.push({
      type: "usage",
      usage: {
        inputTokens: typeof u.input_tokens === "number" ? u.input_tokens : null,
        outputTokens: typeof u.output_tokens === "number" ? u.output_tokens : null,
        costUsd: null,
      },
    });
  } else if (payload.type === "item.completed" && payload.item && typeof payload.item === "object") {
    const item = payload.item as Record<string, unknown>;
    if (item.type === "command_execution") {
      events.push({
        type: "tool_start",
        tool: "Bash",
        arg: String(item.command ?? ""),
      });
      events.push({
        type: "tool_result",
        output: truncateText(String(item.aggregated_output ?? ""), 400),
        isError: Number(item.exit_code ?? 0) !== 0,
      });
    } else if (item.type === "agent_message" && typeof item.text === "string") {
      events.push({ type: "assistant_text", text: item.text.trim() });
    }
  } else if (payload.type === "message" && payload.role === "assistant" && typeof payload.content === "string") {
    events.push({ type: "assistant_text", text: payload.content.trim() });
  } else if (typeof payload.text === "string" && payload.text.trim()) {
    events.push({ type: "assistant_text", text: payload.text.trim() });
  }

  return events;
}

function summarizeToolInput(tool: string, input: Record<string, unknown>): string {
  if (typeof input.command === "string") return input.command;
  if (typeof input.CommandLine === "string") return input.CommandLine;
  if (typeof input.file_path === "string") return input.file_path;
  if (typeof input.path === "string") return input.path;
  if (typeof input.Path === "string") return input.Path;
  if (typeof input.AbsolutePath === "string") return input.AbsolutePath;
  if (typeof input.pattern === "string") return input.pattern;
  if (typeof input.query === "string") return input.query;
  if (typeof input.Query === "string") return input.Query;
  const json = JSON.stringify(input);
  return json === "{}" ? tool : truncateText(json, 120);
}

function truncateText(text: string, max: number): string {
  const clean = text.trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export async function runProviderTurn(
  input: ProviderRunInput,
  callbacks: ProviderRunCallbacks = {},
): Promise<ProviderRunResult> {
  const { binary, args, stdin } = buildProviderCommand(input);
  const installed = Boolean(Bun.which(binary));

  // If binary is missing or AGENTE_DEMO_MODE=1, return a transparent, non-crashing response
  if (input.demoMode || !installed) {
    const started = Date.now();
    const fakeSession = input.sessionId ?? `ses_${Math.random().toString(16).slice(2, 7)}`;
    callbacks.onSessionId?.(fakeSession);

    if (input.demoMode) {
      if (input.orchestratorMode) {
        await Bun.sleep(60);
        if (input.signal?.aborted) {
          return {
            sessionId: fakeSession,
            finalText: "Ejecución cancelada por el usuario.",
            exitCode: 130,
            durationMs: Date.now() - started,
            usedFallback: true,
            cancelled: true,
          };
        }
        const marker = "Mensaje del usuario:\n";
        const markerIdx = input.prompt.lastIndexOf(marker);
        const userText =
          markerIdx !== -1
            ? input.prompt.slice(markerIdx + marker.length).trim()
            : input.prompt.trim();

        const prMatch = /#(\d+)/.exec(userText);
        const repoMatch = /([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)/.exec(userText);
        const needsThread =
          Boolean(prMatch) ||
          Boolean(repoMatch) ||
          /\b(revisa|diagnostica|arregla|corrige|fix|bug|test|tests|ci|build|implementa|refactor|analiza|diff|commit|pr|pull request|repo)\b/i.test(
            userText,
          );

        let text: string;
        if (/\b(?:cre[aá]|arm[aá]|prepar[aá])(?:me)?\s+(?:una\s+)?misi[oó]n\b/i.test(userText)) {
          const action = {
            action: "mission_draft",
            title: userText.slice(0, 100),
            objective: userText.slice(0, 2400),
            criteria: "Verificar la entrega con evidencia del resultado.",
          };
          text = `Preparé un borrador de demostración en Misiones.\n\n<app_action>${JSON.stringify(action)}</app_action>`;
        } else if (/\b(si|cuando)\b.*factura/i.test(userText)) {
          text = 'Preparé un borrador de ejemplo. Podés probarlo y activarlo en Proactividad.\n\n<app_action>{"action":"rule_draft","name":"Revisar facturas","trigger":"gmail.received","contains":"factura","effect":"task","template":"Revisar {titulo}","delayHours":24}</app_action>';
        } else if (/\bvigila\s+todos\b/i.test(userText)) {
          text =
            'Listo, agregué todos tus repositorios activos de GitHub a vigilancia.\n\n<app_action>{"action":"watch_all_repos","includeArchived":false,"includePrivate":true}</app_action>';
        } else if (/\bguarda.*memoria|recuerda\s+que\b/i.test(userText)) {
          text = `Guardado en mi memoria persistente para futuras conversaciones.\n\n<app_action>${JSON.stringify({ action: "memory_write", file: "projects.md", mode: "append", content: userText })}</app_action>`;
        } else if (/\b(anotame|anota|agrega.*inbox|pendiente:)\b/i.test(userText)) {
          const cleanTitle = userText
            .replace(/^(anotame|anota|agrega al inbox|pendiente:)\s*/i, "")
            .trim() || userText;
          text = `Listo, lo anoté en tu Inbox.\n\n<app_action>${JSON.stringify({ action: "task_add", title: cleanTitle, domain: "personal", priority: "normal" })}</app_action>`;
        } else if (/\benviar\s+mail|manda\s+un\s+mail\b/i.test(userText)) {
          text =
            'Preparé el correo para enviar; confirmalo abajo antes de enviarlo.\n\n<app_action>{"action":"gmail_send","to":"destinatario@ejemplo.com","subject":"Seguimiento","body":"Hola, te confirmo lo acordado."}</app_action>';
        } else if (/\bbriefing\b/i.test(userText)) {
          text =
            "### Briefing matutino (demo)\n- **Agenda:** revisá tus eventos sincronizados de hoy.\n- **Correos:** sin urgencias bloqueantes.\n- **Foco:** avanzá primero con tus pendientes de prioridad alta.";
        } else if (/\b(descargar|instalar|bajar).*(app|android|apk|celular|móvil|movil)\b/i.test(userText)) {
          text =
            'Activé el acceso remoto y te dejo el QR aquí abajo: escanealo con tu Android, instalá el APK y abrí la app (ya entra conectada directo).\n\n<app_action>{"action":"mobile_setup","enableTailscale":true,"buildIfMissing":true}</app_action>';
        } else if (needsThread) {
          const directive = {
            title:
              userText.length > 36
                ? `${userText.slice(0, 35).trim()}…`
                : userText,
            prompt: userText,
            repo: repoMatch?.[1] ?? null,
            prNumber: prMatch ? Number.parseInt(prMatch[1], 10) : null,
            readOnly: !/\b(arregla|corrige|fix|implementa|refactor|edita|modifica|agrega)\b/i.test(
              userText,
            ),
          };
          text = `Me encargo, lanzo un hilo para trabajar en esto.\n\n<spawn_thread>${JSON.stringify(directive)}</spawn_thread>`;
        } else {
          text = `¡Hola! ¿En qué te ayudo?`;
        }

        // Emit realistic chunked deltas in demo mode too
        const words = text.match(/\S+\s*/g) ?? [text];
        let acc = "";
        for (const w of words) {
          if (input.signal?.aborted) break;
          acc += w;
          callbacks.onTextDelta?.(w, acc);
          await Bun.sleep(10);
        }
        callbacks.onAssistantText?.(text);
        return {
          sessionId: fakeSession,
          finalText: text,
          exitCode: 0,
          durationMs: Date.now() - started,
          usedFallback: true,
        };
      }

      callbacks.onToolStart?.("Thinking", `${input.provider} · ${input.model} (${input.effort})`);
      await Bun.sleep(300);
      if (input.signal?.aborted) {
        return {
          sessionId: fakeSession,
          finalText: "Ejecución cancelada por el usuario.",
          exitCode: 130,
          durationMs: Date.now() - started,
          usedFallback: true,
          cancelled: true,
        };
      }
      callbacks.onToolResult?.("Análisis completado en modo demo.", false);
      if (input.demoResult) {
        return { sessionId: fakeSession, finalText: input.demoResult, exitCode: 0,
          durationMs: Date.now() - started, usedFallback: true };
      }
      const text = `[Modo demo] Procesé tu mensaje con \`${input.provider} / ${input.model}\` (esfuerzo \`${input.effort}\`). Cuando corras el daemon en tu Windows con \`${binary}\` instalado, este hilo ejecutará la CLI real con \`--resume ${fakeSession}\`.`;
      callbacks.onAssistantText?.(text);
      return {
        sessionId: fakeSession,
        finalText: text,
        exitCode: 0,
        durationMs: Date.now() - started,
        usedFallback: true,
      };
    }

    const msg = `No encontré \`${binary}\` en el \`PATH\` de esta máquina. Instálalo (o cambia de proveedor en el selector de abajo) para que pueda lanzar hilos reales con \`${binary}\`.`;
    callbacks.onToolStart?.("Check", `which ${binary}`);
    callbacks.onToolResult?.(`Binary '${binary}' not found on PATH`, true);
    callbacks.onAssistantText?.(msg);
    return {
      sessionId: fakeSession,
      finalText: msg,
      exitCode: 127,
      durationMs: Date.now() - started,
      usedFallback: true,
    };
  }

  let capturedSessionId: string | null = input.sessionId ?? null;
  let lastAssistantText = "";
  let streamedText = "";
  let capturedUsage: ProviderUsage | undefined;
  const startedToolIds = new Set<string>();
  const rawStdoutFallback: string[] = [];
  const stderrLines: string[] = [];

  const res = await streamCommandLines(
    binary,
    args,
    {
      onStdoutLine: (line) => {
        const parsed = parseStreamLine(input.provider, line);
        if (parsed.length === 0) {
          rawStdoutFallback.push(line);
          return;
        }
        for (const ev of parsed) {
          if (ev.type === "session" && ev.sessionId) {
            capturedSessionId = ev.sessionId;
            callbacks.onSessionId?.(ev.sessionId);
          } else if (ev.type === "tool_start" && ev.tool) {
            if (ev.toolUseId) {
              if (startedToolIds.has(ev.toolUseId)) continue;
              startedToolIds.add(ev.toolUseId);
            }
            callbacks.onToolStart?.(ev.tool, ev.arg ?? "", ev.toolUseId);
          } else if (ev.type === "tool_result") {
            callbacks.onToolResult?.(ev.output ?? "", Boolean(ev.isError), ev.toolUseId);
          } else if (ev.type === "assistant_delta" && ev.text) {
            streamedText += ev.text;
            callbacks.onTextDelta?.(ev.text, streamedText);
          } else if (ev.type === "assistant_text" && ev.text) {
            lastAssistantText = ev.text;
          } else if (ev.type === "usage" && ev.usage) {
            capturedUsage = ev.usage;
          }
        }
      },
      onStderrLine: (line) => {
        stderrLines.push(line);
      },
    },
    {
      cwd: input.cwd,
      stdin,
      env: input.provider === "agy" ? { AGY_UNATTENDED: "1" } : undefined,
      signal: input.signal,
    },
  );

  const cancelled = Boolean(input.signal?.aborted);
  const finalText = cancelled
    ? "Ejecución cancelada por el usuario."
    : lastAssistantText ||
      streamedText.trim() ||
      rawStdoutFallback.join("\n").trim() ||
      (res.exitCode !== 0
        ? `La CLI \`${binary}\` finalizó con código ${res.exitCode}: ${truncateText(stderrLines.join(" "), 300)}`
        : "Hilo finalizado sin salida adicional.");

  callbacks.onAssistantText?.(finalText);

  return {
    sessionId: capturedSessionId,
    finalText,
    exitCode: cancelled ? 130 : res.exitCode,
    durationMs: res.durationMs,
    usedFallback: false,
    cancelled,
    usage: capturedUsage,
  };
}
