import {
  PROVIDERS,
  resolveCliModelArg,
  type EffortLevel,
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
  demoMode?: boolean;
  signal?: AbortSignal;
}

export interface ParsedCliEvent {
  type: "session" | "tool_start" | "tool_result" | "assistant_text";
  sessionId?: string;
  toolUseId?: string;
  tool?: string;
  arg?: string;
  output?: string;
  text?: string;
  isError?: boolean;
}

export interface ProviderRunCallbacks {
  onSessionId?: (sessionId: string) => void;
  onToolStart?: (tool: string, arg: string, toolUseId?: string) => void;
  onToolResult?: (output: string, isError: boolean, toolUseId?: string) => void;
  onAssistantText?: (text: string) => void;
}

export interface ProviderRunResult {
  sessionId: string | null;
  finalText: string;
  exitCode: number;
  durationMs: number;
  usedFallback: boolean;
}

/**
 * Builds the CLI binary and argument vector for each supported local AI CLI.
 */
export function buildProviderCommand(input: ProviderRunInput): {
  binary: string;
  args: string[];
} {
  const spec = PROVIDERS[input.provider];
  const cliModel = resolveCliModelArg(input.provider, input.model);

  if (input.provider === "claude") {
    const args = [
      "-p",
      input.prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      cliModel,
      "--effort",
      input.effort,
    ];
    if (input.sessionId) {
      args.push("--resume", input.sessionId);
    }
    if (input.readOnly) {
      args.push("--permission-mode", "plan");
    }
    return { binary: spec.binary, args };
  }

  if (input.provider === "codex") {
    const args = ["exec", "--json", "-m", cliModel, "-c", `model_reasoning_effort=${input.effort}`];
    if (input.readOnly) {
      args.push("--sandbox", "read-only");
    }
    if (input.sessionId) {
      args.push("resume", input.sessionId, input.prompt);
    } else {
      args.push(input.prompt);
    }
    return { binary: spec.binary, args };
  }

  if (input.provider === "gemini") {
    const args = ["-p", input.prompt, "--output-format", "stream-json", "-m", cliModel];
    if (input.sessionId) {
      args.push("--resume", input.sessionId);
    }
    return { binary: spec.binary, args };
  }

  // opencode
  const args = ["run", "--format", "json", "-m", cliModel];
  if (input.sessionId) {
    args.push("--session", input.sessionId);
  }
  args.push(input.prompt);
  return { binary: spec.binary, args };
}

/**
 * Parses NDJSON streaming lines emitted by Claude Code, Gemini CLI, or Codex CLI
 * into normalized thread step & assistant text events.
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

  // Capture session ID from init / thread events
  const sessionId =
    (typeof payload.session_id === "string" && payload.session_id) ||
    (typeof payload.thread_id === "string" && payload.thread_id) ||
    undefined;
  if (sessionId) {
    events.push({ type: "session", sessionId });
  }

  // Claude Code stream-json format
  if (provider === "claude") {
    if (payload.type === "assistant" && payload.message && typeof payload.message === "object") {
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
    } else if (payload.type === "result" && typeof payload.result === "string" && payload.result.trim()) {
      events.push({ type: "assistant_text", text: payload.result.trim() });
    }
    return events;
  }

  // Generic JSON event parsing for Codex / Gemini / OpenCode
  if (payload.type === "item.completed" && payload.item && typeof payload.item === "object") {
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
  if (typeof input.file_path === "string") return input.file_path;
  if (typeof input.path === "string") return input.path;
  if (typeof input.pattern === "string") return input.pattern;
  if (typeof input.query === "string") return input.query;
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
  const { binary, args } = buildProviderCommand(input);
  const installed = Boolean(Bun.which(binary));

  // If binary is missing or AGENTE_DEMO_MODE=1, return a transparent, non-crashing response
  if (input.demoMode || !installed) {
    const started = Date.now();
    const fakeSession = input.sessionId ?? `ses_${Math.random().toString(16).slice(2, 7)}`;
    callbacks.onSessionId?.(fakeSession);

    if (input.demoMode) {
      callbacks.onToolStart?.("Thinking", `${input.provider} · ${input.model} (${input.effort})`);
      await Bun.sleep(300);
      callbacks.onToolResult?.("Análisis completado en modo demo.", false);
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
            callbacks.onToolStart?.(ev.tool, ev.arg ?? "", ev.toolUseId);
          } else if (ev.type === "tool_result") {
            callbacks.onToolResult?.(ev.output ?? "", Boolean(ev.isError), ev.toolUseId);
          } else if (ev.type === "assistant_text" && ev.text) {
            lastAssistantText = ev.text;
          }
        }
      },
      onStderrLine: (line) => {
        stderrLines.push(line);
      },
    },
    {
      cwd: input.cwd,
      signal: input.signal,
    },
  );

  const finalText =
    lastAssistantText ||
    rawStdoutFallback.join("\n").trim() ||
    (res.exitCode !== 0
      ? `La CLI \`${binary}\` finalizó con código ${res.exitCode}: ${truncateText(stderrLines.join(" "), 300)}`
      : "Hilo finalizado sin salida adicional.");

  callbacks.onAssistantText?.(finalText);

  return {
    sessionId: capturedSessionId,
    finalText,
    exitCode: res.exitCode,
    durationMs: res.durationMs,
    usedFallback: false,
  };
}
