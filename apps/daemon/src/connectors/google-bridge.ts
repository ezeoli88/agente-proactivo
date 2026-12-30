import type {
  CalendarConflict,
  CalendarEventSummary,
  ConnectorState,
  ConnectorTransport,
  GmailMessageSummary,
  McpServerState,
  PendingActionKind,
} from "@agente-proactivo/shared";
import { runCommand } from "../runner/spawn";
import { detectCalendarConflicts, parseIcsEvents } from "./ics-parser";
import { invokeMcpServerTool } from "./mcp-client";

export interface CalendarAlert {
  dedupKey: string;
  kind: "upcoming_event" | "conflict";
  title: string;
  summary: string;
  event?: CalendarEventSummary;
}

export interface GmailAlert {
  dedupKey: string;
  message: GmailMessageSummary;
  summary: string;
}

/**
 * Extracts a JSON payload from direct JSON, Claude `--output-format json` envelopes,
 * or Markdown ```json fenced blocks.
 */
export function extractJsonPayload<T>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Unwrap Claude `--output-format json` or agy `--output-format json` envelope first
  try {
    const top = JSON.parse(trimmed) as Record<string, unknown>;
    if (top && typeof top === "object") {
      if (typeof top.result === "string") {
        const inner = extractJsonPayload<T>(top.result);
        if (inner !== null) return inner;
      }
      if (typeof top.response === "string") {
        const inner = extractJsonPayload<T>(top.response);
        if (inner !== null) return inner;
      }
      if ("events" in top || "messages" in top || "ok" in top) {
        return top as unknown as T;
      }
    }
  } catch {
    // fall through to fenced / brace extraction
  }

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch) {
    try {
      return JSON.parse(fenceMatch[1].trim()) as T;
    } catch {
      // fall through
    }
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as T;
    } catch {
      return null;
    }
  }

  return null;
}

function normalizeCalendarEvents(raw: unknown): CalendarEventSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: CalendarEventSummary[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const title = String(obj.title ?? obj.summary ?? "").trim();
    const start = String(obj.start ?? "").trim();
    if (!title || !start) continue;
    const end = String(obj.end ?? start).trim();
    out.push({
      id: String(obj.id ?? `evt_${start}_${title.slice(0, 10)}`),
      title,
      start,
      end,
      allDay: Boolean(obj.allDay),
      location:
        typeof obj.location === "string" && obj.location.trim()
          ? obj.location.trim()
          : null,
      attendees: Array.isArray(obj.attendees)
        ? obj.attendees.map(String).filter(Boolean)
        : [],
      meetLink:
        typeof obj.meetLink === "string" && obj.meetLink.trim()
          ? obj.meetLink.trim()
          : null,
      calendarName:
        typeof obj.calendarName === "string" && obj.calendarName.trim()
          ? obj.calendarName.trim()
          : null,
    });
  }
  out.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return out;
}

function normalizeGmailMessages(raw: unknown): GmailMessageSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: GmailMessageSummary[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const id = String(obj.id ?? "").trim();
    const subject = String(obj.subject ?? "(sin asunto)").trim();
    if (!id && !subject) continue;
    out.push({
      id: id || `msg_${subject.slice(0, 12)}`,
      threadId:
        typeof obj.threadId === "string" && obj.threadId.trim()
          ? obj.threadId.trim()
          : null,
      from: String(obj.from ?? "desconocido").trim(),
      subject,
      snippet: String(obj.snippet ?? "").trim().slice(0, 220),
      date: String(obj.date ?? new Date().toISOString()).trim(),
      unread: obj.unread !== false,
      important: Boolean(obj.important),
      needsReply: Boolean(obj.needsReply),
    });
  }
  return out;
}

const CLAUDE_GMAIL_READ_TOOLS = [
  "mcp__claude_ai_Gmail__search_threads",
  "mcp__claude_ai_Gmail__get_thread",
  "mcp__claude_ai_Gmail__get_message",
  "mcp__claude_ai_Gmail__list_labels",
].join(",");

const CLAUDE_GCAL_READ_TOOLS = [
  "mcp__claude_ai_Google_Calendar__list_calendars",
  "mcp__claude_ai_Google_Calendar__list_events",
  "mcp__claude_ai_Google_Calendar__search_events",
  "mcp__claude_ai_Google_Calendar__get_event",
].join(",");

const CLAUDE_GMAIL_DRAFT_TOOLS = [
  "mcp__claude_ai_Gmail__create_draft",
  "mcp__claude_ai_Gmail__search_threads",
  "mcp__claude_ai_Gmail__get_thread",
].join(",");

const CLAUDE_GMAIL_WRITE_TOOLS = [
  "mcp__claude_ai_Gmail__send_message",
  "mcp__claude_ai_Gmail__reply",
  "mcp__claude_ai_Gmail__get_message",
  "mcp__claude_ai_Gmail__get_thread",
].join(",");

const CLAUDE_GCAL_WRITE_TOOLS = [
  "mcp__claude_ai_Google_Calendar__create_event",
  "mcp__claude_ai_Google_Calendar__update_event",
  "mcp__claude_ai_Google_Calendar__delete_event",
  "mcp__claude_ai_Google_Calendar__list_events",
  "mcp__claude_ai_Google_Calendar__get_event",
].join(",");

export function checkCliEnvelopeErrors(stdout: string): string | null {
  try {
    const top = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (!top || typeof top !== "object") return null;

    if (Array.isArray(top.denied_actions) && top.denied_actions.length > 0) {
      const names = top.denied_actions
        .map((d) =>
          d && typeof d === "object"
            ? String((d as Record<string, unknown>).display_name ?? (d as Record<string, unknown>).action ?? "tool")
            : String(d),
        )
        .join(", ");
      return `Permiso denegado en CLI headless (${names}).`;
    }

    if (Array.isArray(top.permission_denials) && top.permission_denials.length > 0) {
      const names = top.permission_denials
        .map((d) =>
          d && typeof d === "object"
            ? String((d as Record<string, unknown>).tool_name ?? "tool")
            : String(d),
        )
        .join(", ");
      return `Permiso MCP denegado (${names}).`;
    }

    if (top.is_error === true) {
      const msg = typeof top.result === "string" ? top.result : "Error en CLI";
      return msg.slice(0, 260);
    }

    if (typeof top.error === "string" && top.error.trim()) {
      return top.error.trim().slice(0, 260);
    }
  } catch {
    // not a single JSON envelope
  }
  return null;
}

async function runProviderBridgePrompt(params: {
  transport: ConnectorTransport;
  prompt: string;
  readOnly: boolean;
  claudeAllowedTools?: string;
  agyAllowRules?: string[];
  agyDenyRules?: string[];
  unattended?: boolean;
  cwd?: string;
  timeoutMs?: number;
}): Promise<{ ok: boolean; stdout: string; error?: string }> {
  const timeoutMs = params.timeoutMs ?? 90_000;

  if (params.transport === "agy_plugin") {
    if (!Bun.which("agy")) {
      return { ok: false, stdout: "", error: "CLI `agy` no encontrada en PATH." };
    }
    const args = ["-p", params.prompt, "--output-format", "json"];
    if (
      (params.agyAllowRules && params.agyAllowRules.length > 0) ||
      (params.agyDenyRules && params.agyDenyRules.length > 0)
    ) {
      const permissions: Record<string, string[]> = {};
      if (params.agyAllowRules?.length) permissions.allow = params.agyAllowRules;
      if (params.agyDenyRules?.length) permissions.deny = params.agyDenyRules;
      args.push("--settings", JSON.stringify({ permissions }));
    }
    const res = await runCommand("agy", args, {
      cwd: params.cwd,
      timeoutMs,
      env:
        params.readOnly || params.unattended
          ? { AGY_UNATTENDED: "1" }
          : undefined,
    });
    if (res.exitCode !== 0) {
      return {
        ok: false,
        stdout: res.stdout,
        error: (res.stderr || res.stdout || `agy exit ${res.exitCode}`).slice(0, 280),
      };
    }
    const envelopeErr = checkCliEnvelopeErrors(res.stdout);
    if (envelopeErr) {
      return { ok: false, stdout: res.stdout, error: envelopeErr };
    }
    return { ok: true, stdout: res.stdout };
  }

  // Default: claude_mcp (uses authenticated claude.ai Google Calendar & Gmail MCPs)
  if (!Bun.which("claude")) {
    return {
      ok: false,
      stdout: "",
      error: "CLI `claude` no encontrada en PATH (cambia el transporte a agy_plugin o ics).",
    };
  }
  const args = [
    "-p",
    params.prompt,
    "--output-format",
    "json",
    "--model",
    "haiku",
    "--disallowedTools",
    "Bash,Edit,Write,NotebookEdit",
  ];
  if (params.claudeAllowedTools) {
    args.push("--allowedTools", params.claudeAllowedTools);
  }
  const res = await runCommand("claude", args, {
    cwd: params.cwd,
    timeoutMs,
  });
  if (res.exitCode !== 0) {
    return {
      ok: false,
      stdout: res.stdout,
      error: (res.stderr || res.stdout || `claude exit ${res.exitCode}`).slice(0, 280),
    };
  }
  const envelopeErr = checkCliEnvelopeErrors(res.stdout);
  if (envelopeErr) {
    return { ok: false, stdout: res.stdout, error: envelopeErr };
  }
  return { ok: true, stdout: res.stdout };
}

export async function syncGoogleCalendar(
  connector: ConnectorState,
  opts: {
    demoMode?: boolean;
    cwd?: string;
    mcpServer?: McpServerState | null;
  } = {},
): Promise<{
  events: CalendarEventSummary[];
  conflicts: CalendarConflict[];
  account?: string | null;
  summary: string;
}> {
  const lookaheadDays = Math.max(1, Math.min(30, connector.config.lookaheadDays ?? 7));

  if (opts.demoMode) {
    const now = Date.now();
    const events: CalendarEventSummary[] = [
      {
        id: "demo_evt_1",
        title: "Daily equipo + revisión roadmap",
        start: new Date(now + 45 * 60_000).toISOString(),
        end: new Date(now + 75 * 60_000).toISOString(),
        allDay: false,
        location: "Google Meet",
        attendees: ["equipo@ejemplo.com"],
        meetLink: "https://meet.google.com/abc-defg-hij",
        calendarName: "Principal",
      },
      {
        id: "demo_evt_2",
        title: "Turno odontología",
        start: new Date(now + 5 * 3_600_000).toISOString(),
        end: new Date(now + 6 * 3_600_000).toISOString(),
        allDay: false,
        location: "Consultorio Centro",
        attendees: [],
        meetLink: null,
        calendarName: "Personal",
      },
    ];
    const conflicts = detectCalendarConflicts(events);
    return {
      events,
      conflicts,
      summary: `${events.length} eventos próximos (demo)`,
    };
  }

  // Zero-token ICS feed sync
  if (connector.transport === "ics") {
    const icsUrl = connector.config.icsUrl?.trim();
    if (!icsUrl) {
      throw new Error("Falta la URL .ics en la configuración de Google Calendar.");
    }
    const res = await fetch(icsUrl);
    if (!res.ok) {
      throw new Error(`No se pudo descargar el feed ICS (HTTP ${res.status}).`);
    }
    const text = await res.text();
    const events = parseIcsEvents(text, { daysAhead: lookaheadDays });
    const conflicts = detectCalendarConflicts(events);
    return {
      events,
      conflicts,
      summary:
        events.length === 0
          ? "sin eventos próximos"
          : `${events.length} eventos (${lookaheadDays}d)${conflicts.length > 0 ? ` · ${conflicts.length} conflicto(s)` : ""}`,
    };
  }

  // Direct MCP server sync (zero LLM tokens)
  if (connector.transport === "mcp" && opts.mcpServer) {
    const listTool = opts.mcpServer.tools.find((t) =>
      /list.*event|events|today/i.test(t.name),
    );
    if (!listTool) {
      throw new Error(
        `El servidor MCP "${opts.mcpServer.name}" no expone una herramienta de listado de eventos.`,
      );
    }
    const res = await invokeMcpServerTool(opts.mcpServer, listTool.name, {});
    const parsed = extractJsonPayload<{ events?: unknown }>(res.text);
    const events = normalizeCalendarEvents(parsed?.events ?? []);
    const conflicts = detectCalendarConflicts(events);
    return {
      events,
      conflicts,
      summary: `${events.length} eventos vía MCP`,
    };
  }

  const now = new Date();
  const endDate = new Date(now.getTime() + lookaheadDays * 86_400_000);
  const startStr = now.toISOString();
  const endStr = endDate.toISOString();

  const prompt = [
    connector.transport === "agy_plugin"
      ? `Ejecuta \`gcalendar readonly events --start ${startStr} --end ${endStr} --max 40 --json\` para consultar los eventos del calendario principal del usuario.`
      : `Usa \`mcp__claude_ai_Google_Calendar__list_events\` (y opcionalmente \`list_calendars\`) para listar los eventos del calendario principal del usuario entre ${startStr} y ${endStr} (máximo 40 eventos).`,
    "NO modifiques nada. Responde ÚNICAMENTE con un objeto JSON válido con este esquema exacto (sin texto adicional):",
    '{"account":"email del calendario si aparece o null","events":[{"id":"string","title":"string","start":"ISO-8601","end":"ISO-8601","allDay":false,"location":null,"attendees":[],"meetLink":null,"calendarName":null}]}',
  ].join("\n");

  const run = await runProviderBridgePrompt({
    transport: connector.transport,
    prompt,
    readOnly: true,
    claudeAllowedTools: CLAUDE_GCAL_READ_TOOLS,
    agyAllowRules: [
      "command(regex:gcalendar --version)",
      "command(regex:gcalendar readonly .*)",
    ],
    agyDenyRules: ["command(regex:gcalendar mutate .*)"],
    cwd: opts.cwd,
  });

  if (!run.ok) {
    throw new Error(run.error || "Error consultando Google Calendar.");
  }

  const parsed = extractJsonPayload<{
    account?: string | null;
    events?: unknown;
  }>(run.stdout);
  if (!parsed) {
    throw new Error("No se pudo interpretar el JSON de Google Calendar.");
  }

  const events = normalizeCalendarEvents(parsed.events);
  const conflicts = detectCalendarConflicts(events);
  const account =
    typeof parsed.account === "string" && parsed.account.includes("@")
      ? parsed.account.trim()
      : null;
  return {
    events,
    conflicts,
    account,
    summary:
      events.length === 0
        ? "sin eventos próximos"
        : `${events.length} eventos (${lookaheadDays}d)${conflicts.length > 0 ? ` · ${conflicts.length} conflicto(s)` : ""}`,
  };
}

export async function syncGmail(
  connector: ConnectorState,
  opts: {
    demoMode?: boolean;
    cwd?: string;
    mcpServer?: McpServerState | null;
  } = {},
): Promise<{
  messages: GmailMessageSummary[];
  unreadCount: number;
  account?: string | null;
  summary: string;
}> {
  const query =
    connector.config.gmailQuery?.trim() ||
    "is:unread newer_than:3d -category:promotions -category:social";

  if (opts.demoMode) {
    const messages: GmailMessageSummary[] = [
      {
        id: "demo_mail_1",
        threadId: "demo_thr_1",
        from: "Clínica San Lucas <turnos@clinica.example>",
        subject: "Confirmación de turno · Viernes 10:30",
        snippet: "Te recordamos tu turno de control anual para el viernes a las 10:30 hs.",
        date: new Date().toISOString(),
        unread: true,
        important: true,
        needsReply: false,
      },
      {
        id: "demo_mail_2",
        threadId: "demo_thr_2",
        from: "Martín López <martin@cliente.example>",
        subject: "¿Confirmamos entrega del viernes?",
        snippet: "Hola Eze, ¿llegamos bien con la demo para el viernes a la tarde?",
        date: new Date().toISOString(),
        unread: true,
        important: true,
        needsReply: true,
      },
    ];
    return {
      messages,
      unreadCount: messages.length,
      summary: `${messages.length} correos relevantes sin leer (demo)`,
    };
  }

  if (connector.transport === "mcp" && opts.mcpServer) {
    const searchTool = opts.mcpServer.tools.find((t) =>
      /search.*mail|list.*message|messages/i.test(t.name),
    );
    if (!searchTool) {
      throw new Error(
        `El servidor MCP "${opts.mcpServer.name}" no expone búsqueda de correos.`,
      );
    }
    const res = await invokeMcpServerTool(opts.mcpServer, searchTool.name, {
      query,
      maxResults: 12,
    });
    const parsed = extractJsonPayload<{ messages?: unknown; unreadCount?: number }>(
      res.text,
    );
    const messages = normalizeGmailMessages(parsed?.messages ?? []);
    const unreadCount =
      typeof parsed?.unreadCount === "number"
        ? parsed.unreadCount
        : messages.filter((m) => m.unread).length;
    return {
      messages,
      unreadCount,
      summary:
        messages.length === 0
          ? "sin correos pendientes"
          : `${unreadCount} sin leer · ${messages.filter((m) => m.important || m.needsReply).length} clave`,
    };
  }

  const prompt = [
    connector.transport === "agy_plugin"
      ? `Ejecuta \`gmail readonly read "${query}" --max 12\` (o \`gmail readonly search "${query}" --max 12\`) en modo solo lectura para listar los correos recientes del usuario.`
      : `Usa \`mcp__claude_ai_Gmail__search_threads\` con la consulta "${query}" (y \`get_thread\` si falta asunto/remitente/snippet) para listar los últimos 12 correos.`,
    "Incluye TODOS los correos devueltos por la búsqueda en `messages`. Marca `important: true` si es un correo humano, personal, turno, factura, vencimiento, banco o prueba del usuario; marca `needsReply: true` si esperan respuesta.",
    "NO envíes ni modifiques nada. Responde ÚNICAMENTE con un objeto JSON válido con este esquema exacto:",
    '{"account":"email de la cuenta si aparece o null","unreadCount":0,"messages":[{"id":"string","threadId":null,"from":"Nombre <mail>","subject":"string","snippet":"resumen corto","date":"ISO-8601","unread":true,"important":false,"needsReply":false}]}',
  ].join("\n");

  const run = await runProviderBridgePrompt({
    transport: connector.transport,
    prompt,
    readOnly: true,
    claudeAllowedTools: CLAUDE_GMAIL_READ_TOOLS,
    agyAllowRules: [
      "command(regex:gmail --version)",
      "command(regex:gmail readonly .*)",
    ],
    agyDenyRules: ["command(regex:gmail mutate .*)"],
    cwd: opts.cwd,
  });

  if (!run.ok) {
    throw new Error(run.error || "Error consultando Gmail.");
  }

  const parsed = extractJsonPayload<{
    account?: string | null;
    messages?: unknown;
    unreadCount?: number;
  }>(run.stdout);
  if (!parsed) {
    throw new Error("No se pudo interpretar el JSON de Gmail.");
  }

  const messages = normalizeGmailMessages(parsed.messages);
  const unreadCount =
    typeof parsed.unreadCount === "number" && parsed.unreadCount >= messages.length
      ? parsed.unreadCount
      : messages.filter((m) => m.unread).length;
  const account =
    typeof parsed.account === "string" && parsed.account.includes("@")
      ? parsed.account.trim()
      : null;
  const keyCount = messages.filter((m) => m.important || m.needsReply).length;
  return {
    messages,
    unreadCount,
    account,
    summary:
      messages.length === 0
        ? "bandeja despejada"
        : `${unreadCount} sin leer${keyCount > 0 ? ` · ${keyCount} clave` : ""}`,
  };
}

/**
 * Pure deterministic alert detector for upcoming meetings (<= 22 min) and schedule conflicts.
 * Runs at zero LLM cost.
 */
export function detectCalendarAlerts(
  events: CalendarEventSummary[],
  conflicts: CalendarConflict[],
  seenKeys: Set<string>,
  now = new Date(),
): CalendarAlert[] {
  const alerts: CalendarAlert[] = [];
  const nowMs = now.getTime();
  const soonWindowMs = 22 * 60_000;

  for (const evt of events) {
    if (evt.allDay) continue;
    const startMs = Date.parse(evt.start);
    if (Number.isNaN(startMs)) continue;
    const diffMs = startMs - nowMs;
    if (diffMs > 0 && diffMs <= soonWindowMs) {
      const dedupKey = `cal_soon:${evt.id}:${evt.start.slice(0, 16)}`;
      if (seenKeys.has(dedupKey)) continue;
      const mins = Math.max(1, Math.round(diffMs / 60_000));
      const where = evt.meetLink
        ? ` · Meet: ${evt.meetLink}`
        : evt.location
          ? ` · ${evt.location}`
          : "";
      alerts.push({
        dedupKey,
        kind: "upcoming_event",
        title: evt.title,
        summary: `En ${mins} min empieza **${evt.title}**${where}.`,
        event: evt,
      });
    }
  }

  const todayPrefix = now.toISOString().slice(0, 10);
  for (const c of conflicts) {
    if (!c.overlapStart.startsWith(todayPrefix)) continue;
    const dedupKey = `cal_conflict:${todayPrefix}:${c.eventA}|${c.eventB}`;
    if (seenKeys.has(dedupKey)) continue;
    alerts.push({
      dedupKey,
      kind: "conflict",
      title: `Conflicto: ${c.eventA} / ${c.eventB}`,
      summary: `Detecté superposición hoy entre **${c.eventA}** y **${c.eventB}**.`,
    });
  }

  return alerts;
}

/**
 * Pure deterministic detector for new high-signal unread emails.
 */
export function detectGmailAlerts(
  messages: GmailMessageSummary[],
  seenKeys: Set<string>,
): GmailAlert[] {
  const alerts: GmailAlert[] = [];
  for (const m of messages) {
    if (!m.unread) continue;
    if (!m.important && !m.needsReply) continue;
    const dedupKey = `gmail:${m.id}`;
    if (seenKeys.has(dedupKey)) continue;
    alerts.push({
      dedupKey,
      message: m,
      summary: `Correo ${m.needsReply ? "que espera respuesta" : "destacado"} de **${m.from}**: _${m.subject}_.`,
    });
  }
  return alerts;
}

/**
 * Executes a governed Google Calendar or Gmail write action (drafts may run directly;
 * sends and calendar mutations are only called after explicit user approval).
 */
export async function executeGoogleAction(
  kind: PendingActionKind | "gmail_draft",
  payload: Record<string, unknown>,
  opts: {
    transport: ConnectorTransport;
    demoMode?: boolean;
    cwd?: string;
  },
): Promise<{ ok: boolean; text: string }> {
  if (opts.demoMode) {
    return {
      ok: true,
      text: `[Modo demo] Acción \`${kind}\` ejecutada correctamente (${JSON.stringify(payload).slice(0, 160)}).`,
    };
  }

  const effectiveTransport: ConnectorTransport =
    opts.transport === "ics" || opts.transport === "mcp"
      ? Bun.which("claude")
        ? "claude_mcp"
        : "agy_plugin"
      : opts.transport;

  const isAgy = effectiveTransport === "agy_plugin";
  let prompt = "";

  if (kind === "gmail_draft") {
    prompt = [
      isAgy
        ? "Usa `gmail mutate create-draft` para crear SOLO un borrador (NO enviar el correo)."
        : "Usa Gmail MCP para crear ÚNICAMENTE un borrador (draft, SIN enviarlo).",
      `Datos: ${JSON.stringify(payload)}`,
      "Confirma brevemente en español el borrador creado y su ID.",
    ].join("\n");
  } else if (kind === "gmail_send" || kind === "gmail_reply") {
    prompt = [
      isAgy
        ? `El usuario aprobó explícitamente esta acción. Usa \`gmail mutate ${kind === "gmail_reply" ? "reply" : "send"}\` para ejecutarla.`
        : `El usuario aprobó explícitamente esta acción. Usa Gmail MCP para ${kind === "gmail_reply" ? "responder" : "enviar"} el correo.`,
      `Datos exactos aprobados: ${JSON.stringify(payload)}`,
      "Responde brevemente en español confirmando el envío.",
    ].join("\n");
  } else if (
    kind === "gcalendar_create" ||
    kind === "gcalendar_update" ||
    kind === "gcalendar_delete"
  ) {
    const verb =
      kind === "gcalendar_create"
        ? "crear"
        : kind === "gcalendar_update"
          ? "actualizar"
          : "eliminar";
    prompt = [
      isAgy
        ? `El usuario aprobó explícitamente esta acción. Usa \`gcalendar mutate\` para ${verb} el evento.`
        : `El usuario aprobó explícitamente esta acción. Usa Google Calendar MCP para ${verb} el evento.`,
      `Datos exactos aprobados: ${JSON.stringify(payload)}`,
      "Responde brevemente en español confirmando el resultado y el enlace si existe.",
    ].join("\n");
  } else {
    return { ok: false, text: `Acción no soportada: ${kind}` };
  }

  const claudeAllowedTools =
    kind === "gmail_draft"
      ? CLAUDE_GMAIL_DRAFT_TOOLS
      : kind === "gmail_send" || kind === "gmail_reply"
        ? CLAUDE_GMAIL_WRITE_TOOLS
        : CLAUDE_GCAL_WRITE_TOOLS;

  const agyAllowRules =
    kind === "gmail_draft"
      ? [
          "command(regex:gmail --version)",
          "command(regex:gmail readonly .*)",
          "command(regex:gmail mutate create-draft .*)",
        ]
      : kind === "gmail_send" || kind === "gmail_reply"
        ? [
            "command(regex:gmail --version)",
            "command(regex:gmail readonly .*)",
            "command(regex:gmail mutate .*)",
          ]
        : [
            "command(regex:gcalendar --version)",
            "command(regex:gcalendar readonly .*)",
            "command(regex:gcalendar mutate .*)",
          ];

  const res = await runProviderBridgePrompt({
    transport: effectiveTransport,
    prompt,
    readOnly: false,
    unattended: kind === "gmail_draft",
    claudeAllowedTools,
    agyAllowRules,
    cwd: opts.cwd,
    timeoutMs: 90_000,
  });

  if (!res.ok) {
    return {
      ok: false,
      text: res.error || `Falló la ejecución de ${kind}.`,
    };
  }

  const parsed = extractJsonPayload<{ result?: string; response?: string }>(
    res.stdout,
  );
  const text =
    (parsed && typeof parsed.result === "string" && parsed.result.trim()) ||
    (parsed && typeof parsed.response === "string" && parsed.response.trim()) ||
    res.stdout.trim().slice(0, 400) ||
    `Acción ${kind} completada.`;
  return { ok: true, text };
}
