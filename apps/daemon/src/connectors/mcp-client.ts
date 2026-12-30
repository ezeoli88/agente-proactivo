import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  DiscoveredMcpServer,
  McpServerState,
  McpToolInfo,
} from "@agente-proactivo/shared";
import { resolveSpawnCommand, runCommand } from "../runner/spawn";

const MCP_PROTOCOL_VERSION = "2025-03-26";
const CLIENT_INFO = { name: "agente-proactivo", version: "0.2.0" };

const READ_TOKENS = new Set([
  "get",
  "list",
  "read",
  "search",
  "query",
  "find",
  "fetch",
  "describe",
  "show",
  "check",
  "view",
  "inspect",
  "lookup",
  "status",
  "health",
  "ping",
  "summary",
  "history",
  "today",
  "events",
  "calendars",
  "drafts",
  "labels",
  "screenshot",
  "snapshot",
  "scroll",
  "wait",
  "sequentialthinking",
]);

/**
 * Specific tools that are safe for read-only / research workflows even though
 * their name contains a word like `open` or `close` (e.g. opening/closing
 * Antigravity's own temporary browser research tabs).
 */
const SAFE_RESEARCH_TOOLS = new Set([
  "chrome_open_tab",
  "chrome_close_managed_tabs",
  "chrome_screenshot",
  "chrome_scroll",
  "chrome_wait",
  "take_screenshot",
  "take_snapshot",
]);

const WRITE_KEYWORDS =
  /(?:^|_|-)(?:create|add|insert|write|save|set|update|edit|patch|put|post|delete|remove|drop|trash|purge|clear|send|reply|forward|log|record|move|rename|archive|cancel|approve|reject|click|type|fill|submit|navigate|open|close|run|exec|execute|eval|evaluate|mutate|press|select|drag|upload|activate|batch)(?:$|_|-)/i;

/**
 * Conservatively classifies whether an MCP tool is safe for automatic read-only execution.
 * Explicit MCP tool annotations win; otherwise mutating verbs always require approval.
 */
export function inferToolReadOnly(
  toolName: string,
  annotations?: Record<string, unknown>,
): boolean {
  if (annotations && typeof annotations.readOnlyHint === "boolean") {
    return annotations.readOnlyHint;
  }
  if (annotations && annotations.destructiveHint === true) {
    return false;
  }
  const lower = toolName.trim().toLowerCase();
  if (SAFE_RESEARCH_TOOLS.has(lower)) return true;
  if (WRITE_KEYWORDS.test(lower)) return false;
  const parts = lower.split(/[_\-./]+/).filter(Boolean);
  return parts.some((part) => READ_TOKENS.has(part));
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

function parseSseJsonRpc(raw: string, expectedId: number): JsonRpcResponse | null {
  const lines = raw.split(/\r?\n/);
  let lastValid: JsonRpcResponse | null = null;
  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try {
      const parsed = JSON.parse(data) as JsonRpcResponse;
      lastValid = parsed;
      if (parsed.id === expectedId) return parsed;
    } catch {
      // ignore non-json SSE lines
    }
  }
  return lastValid;
}

class HttpMcpSession {
  private sessionId: string | null = null;
  private reqSeq = 1;

  constructor(
    private readonly url: string,
    private readonly headers: Record<string, string>,
    private readonly timeoutMs: number,
  ) {}

  private async postJsonRpc(
    method: string,
    params?: Record<string, unknown>,
    isNotification = false,
  ): Promise<unknown> {
    const id = isNotification ? undefined : this.reqSeq++;
    const body = isNotification
      ? { jsonrpc: "2.0", method, ...(params ? { params } : {}) }
      : { jsonrpc: "2.0", id, method, ...(params ? { params } : {}) };

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...this.headers,
    };
    if (this.sessionId) {
      headers["Mcp-Session-Id"] = this.sessionId;
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);

    try {
      const res = await fetch(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });

      const returnedSession = res.headers.get("mcp-session-id");
      if (returnedSession) {
        this.sessionId = returnedSession;
      }

      if (isNotification) {
        return null;
      }

      const contentType = res.headers.get("content-type") ?? "";
      const rawText = await res.text();
      if (!res.ok) {
        throw new Error(
          `MCP HTTP ${res.status}: ${rawText.slice(0, 240) || res.statusText}`,
        );
      }

      let rpc: JsonRpcResponse | null = null;
      if (contentType.includes("text/event-stream") || rawText.startsWith("event:") || rawText.startsWith("data:")) {
        rpc = parseSseJsonRpc(rawText, id!);
      } else if (rawText.trim()) {
        rpc = JSON.parse(rawText) as JsonRpcResponse;
      }

      if (!rpc) {
        throw new Error("Respuesta MCP HTTP vacía o ilegible.");
      }
      if (rpc.error) {
        throw new Error(rpc.error.message || `MCP error ${rpc.error.code ?? ""}`);
      }
      return rpc.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async initialize(): Promise<void> {
    await this.postJsonRpc("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });
    await this.postJsonRpc("notifications/initialized", undefined, true).catch(
      () => {},
    );
  }

  async listTools(): Promise<McpToolInfo[]> {
    const result = (await this.postJsonRpc("tools/list", {})) as {
      tools?: Array<Record<string, unknown>>;
    } | null;
    return normalizeMcpTools(result?.tools ?? []);
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean; raw: unknown }> {
    const result = (await this.postJsonRpc("tools/call", {
      name,
      arguments: args,
    })) as Record<string, unknown> | null;
    return formatMcpToolResult(result);
  }

  close(): void {
    // Stateless per request; no persistent socket to close
  }
}

class StdioMcpSession {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private reqSeq = 1;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private closed = false;

  constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly env: Record<string, string>,
    private readonly timeoutMs: number,
  ) {}

  private start(): void {
    if (this.proc) return;
    const cmd = resolveSpawnCommand(this.command, this.args);
    const proc = Bun.spawn(cmd, {
      env: { ...process.env, ...this.env },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    this.proc = proc;
    void this.readLoop(proc.stdout);
  }

  private async readLoop(
    stream: ReadableStream<Uint8Array> | number | null | undefined,
  ): Promise<void> {
    if (!stream || typeof stream === "number") return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (!this.closed) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          this.handleLine(line);
        }
      }
      if (buffer.trim()) this.handleLine(buffer);
    } catch {
      // stream closed
    } finally {
      reader.releaseLock();
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("El servidor MCP stdio cerró la conexión."));
        this.pending.delete(id);
      }
    }
  }

  private handleLine(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (!trimmed || !trimmed.startsWith("{")) return;
    let msg: JsonRpcResponse;
    try {
      msg = JSON.parse(trimmed) as JsonRpcResponse;
    } catch {
      return;
    }
    if (typeof msg.id !== "number") return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(msg.id);
    if (msg.error) {
      entry.reject(new Error(msg.error.message || `MCP error ${msg.error.code ?? ""}`));
    } else {
      entry.resolve(msg.result);
    }
  }

  private sendRequest(
    method: string,
    params?: Record<string, unknown>,
    isNotification = false,
  ): Promise<unknown> {
    this.start();
    const stdin = this.proc?.stdin;
    if (!stdin || typeof stdin === "number") {
      return Promise.reject(new Error("stdin no disponible en proceso MCP stdio."));
    }

    if (isNotification) {
      const payload = JSON.stringify({
        jsonrpc: "2.0",
        method,
        ...(params ? { params } : {}),
      });
      stdin.write(`${payload}\n`);
      return Promise.resolve(null);
    }

    const id = this.reqSeq++;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      ...(params ? { params } : {}),
    });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout esperando respuesta MCP (${method})`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        stdin.write(`${payload}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async initialize(): Promise<void> {
    await this.sendRequest("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });
    await this.sendRequest("notifications/initialized", undefined, true);
  }

  async listTools(): Promise<McpToolInfo[]> {
    const result = (await this.sendRequest("tools/list", {})) as {
      tools?: Array<Record<string, unknown>>;
    } | null;
    return normalizeMcpTools(result?.tools ?? []);
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean; raw: unknown }> {
    const result = (await this.sendRequest("tools/call", {
      name,
      arguments: args,
    })) as Record<string, unknown> | null;
    return formatMcpToolResult(result);
  }

  close(): void {
    this.closed = true;
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Sesión MCP cerrada."));
      this.pending.delete(id);
    }
    try {
      this.proc?.kill();
    } catch {
      // ignore
    }
    this.proc = null;
  }
}

function normalizeMcpTools(rawTools: Array<Record<string, unknown>>): McpToolInfo[] {
  const out: McpToolInfo[] = [];
  for (const t of rawTools) {
    const name = typeof t.name === "string" ? t.name.trim() : "";
    if (!name) continue;
    const description =
      typeof t.description === "string" ? t.description.trim() : "";
    const annotations =
      t.annotations && typeof t.annotations === "object"
        ? (t.annotations as Record<string, unknown>)
        : undefined;
    const inputSchema =
      t.inputSchema && typeof t.inputSchema === "object"
        ? (t.inputSchema as Record<string, unknown>)
        : undefined;
    out.push({
      name,
      description,
      readOnlyHint: inferToolReadOnly(name, annotations),
      inputSchema,
    });
  }
  return out;
}

function formatMcpToolResult(
  result: Record<string, unknown> | null,
): { text: string; isError: boolean; raw: unknown } {
  if (!result) {
    return { text: "Sin contenido devuelto por la herramienta MCP.", isError: false, raw: null };
  }
  const isError = Boolean(result.isError);
  if (Array.isArray(result.content)) {
    const parts: string[] = [];
    for (const block of result.content) {
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      if (typeof b.text === "string" && b.text.trim()) {
        parts.push(b.text.trim());
      } else {
        parts.push(JSON.stringify(b));
      }
    }
    const text = parts.join("\n").trim() || JSON.stringify(result);
    return { text, isError, raw: result };
  }
  return {
    text:
      typeof result.text === "string"
        ? result.text
        : JSON.stringify(result, null, 2),
    isError,
    raw: result,
  };
}

function openMcpSession(
  server: Pick<
    McpServerState,
    "transport" | "url" | "command" | "args" | "headers"
  >,
  timeoutMs = 20_000,
): HttpMcpSession | StdioMcpSession {
  if (server.transport === "http") {
    if (!server.url) {
      throw new Error("El servidor MCP HTTP no tiene URL configurada.");
    }
    return new HttpMcpSession(server.url, server.headers ?? {}, timeoutMs);
  }
  if (!server.command) {
    throw new Error("El servidor MCP stdio no tiene comando configurado.");
  }
  return new StdioMcpSession(
    server.command,
    server.args ?? [],
    server.headers ?? {},
    timeoutMs,
  );
}

export async function fetchMcpServerTools(
  server: Pick<
    McpServerState,
    "transport" | "url" | "command" | "args" | "headers"
  >,
  timeoutMs = 20_000,
): Promise<McpToolInfo[]> {
  const session = openMcpSession(server, timeoutMs);
  try {
    await session.initialize();
    return await session.listTools();
  } finally {
    session.close();
  }
}

export async function invokeMcpServerTool(
  server: Pick<
    McpServerState,
    "transport" | "url" | "command" | "args" | "headers"
  >,
  toolName: string,
  args: Record<string, unknown> = {},
  timeoutMs = 30_000,
): Promise<{ text: string; isError: boolean; raw: unknown }> {
  const session = openMcpSession(server, timeoutMs);
  try {
    await session.initialize();
    return await session.callTool(toolName, args);
  } finally {
    session.close();
  }
}

export async function invokeAgyMcpTool(
  serverName: string,
  toolName: string,
  args: Record<string, unknown> = {},
  opts: { cwd?: string; timeoutMs?: number } = {},
): Promise<{ text: string; isError: boolean }> {
  if (!Bun.which("agy")) {
    return {
      text: "CLI `agy` no encontrada en PATH para invocar el MCP.",
      isError: true,
    };
  }
  const allowRule = `mcp(${serverName}/${toolName})`;
  const prompt = [
    `Ejecuta únicamente la herramienta MCP \`${toolName}\` del servidor \`${serverName}\` con estos argumentos JSON exactos:`,
    JSON.stringify(args),
    "Devuelve únicamente el resultado obtenido en texto claro y conciso (sin acciones adicionales).",
  ].join("\n");

  const res = await runCommand(
    "agy",
    [
      "-p",
      prompt,
      "--output-format",
      "json",
      "--settings",
      JSON.stringify({ permissions: { allow: [allowRule] } }),
    ],
    {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? 60_000,
      env: { AGY_UNATTENDED: "1" },
    },
  );

  if (res.exitCode !== 0) {
    return {
      text: (res.stderr || res.stdout || `agy exit ${res.exitCode}`).slice(0, 320),
      isError: true,
    };
  }

  try {
    const env = JSON.parse(res.stdout.trim()) as Record<string, unknown>;
    if (Array.isArray(env.denied_actions) && env.denied_actions.length > 0) {
      return {
        text: `Permiso denegado por agy para ${allowRule}.`,
        isError: true,
      };
    }
    if (typeof env.error === "string" && env.error.trim()) {
      return { text: env.error.trim().slice(0, 320), isError: true };
    }
    if (typeof env.response === "string" && env.response.trim()) {
      return { text: env.response.trim(), isError: false };
    }
  } catch {
    // fall through to raw stdout
  }

  const text = res.stdout.trim();
  return {
    text: text || "Sin salida del servidor MCP vía agy.",
    isError: !text,
  };
}

/**
 * Parses tabular output from `agy mcp list`:
 * NAME  TYPE  STATUS  COMMAND/URL
 * Skips servers marked as `disabled`.
 */
export function parseAgyMcpListOutput(
  stdout: string,
): Array<Omit<DiscoveredMcpServer, "alreadyImported">> {
  const results: Array<Omit<DiscoveredMcpServer, "alreadyImported">> = [];
  const lines = stdout.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^NAME\s+TYPE\s+STATUS/i.test(line)) continue;
    const m = /^(\S+)\s+(http|stdio)\s+(\S+)\s+(.+)$/i.exec(line);
    if (!m) continue;
    const [, name, rawType, status, target] = m;
    if (status.toLowerCase() === "disabled") continue;
    const type = rawType.toLowerCase() as "http" | "stdio";
    if (type === "http") {
      results.push({
        source: "agy",
        name,
        transport: "http",
        url: target.trim(),
        command: null,
        args: [],
      });
    } else {
      const parts = target.trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) continue;
      results.push({
        source: "agy",
        name,
        transport: "stdio",
        url: null,
        command: parts[0],
        args: parts.slice(1),
      });
    }
  }
  return results;
}

/**
 * Parses `agy plugin list` output and returns names of enabled plugins that
 * declare one or more MCP servers.
 */
export function parseAgyPluginListOutput(stdout: string): string[] {
  const pluginsWithMcp: string[] = [];
  const lines = stdout.split(/\r?\n/);
  let currentPlugin: string | null = null;
  let currentEnabled = false;

  for (const raw of lines) {
    const pluginMatch = /^-\s+(\S+)\s+\(([^)]+)\)/.exec(raw.trim());
    if (pluginMatch) {
      currentPlugin = pluginMatch[1].trim();
      currentEnabled = /\benabled\b/i.test(pluginMatch[2]);
      continue;
    }
    if (currentPlugin && currentEnabled && /\bMCP\s+servers?\b/i.test(raw)) {
      if (!pluginsWithMcp.includes(currentPlugin)) {
        pluginsWithMcp.push(currentPlugin);
      }
    }
  }
  return pluginsWithMcp;
}

/**
 * Reads MCP server definitions from enabled `agy` plugins under
 * `~/.gemini/config/plugins/<plugin>/mcp_config.json`, matching agy's runtime
 * naming convention `<plugin>_<serverKey>` and skipping IDE-only UI sidecars.
 */
export function readAgyPluginMcpConfigs(
  pluginNames: string[],
  pluginsRoot = join(homedir(), ".gemini", "config", "plugins"),
): Array<Omit<DiscoveredMcpServer, "alreadyImported">> {
  const out: Array<Omit<DiscoveredMcpServer, "alreadyImported">> = [];
  for (const pluginName of pluginNames) {
    const cfgPath = join(pluginsRoot, pluginName, "mcp_config.json");
    if (!existsSync(cfgPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(cfgPath, "utf8")) as {
        mcpServers?: Record<
          string,
          {
            url?: string;
            serverUrl?: string;
            command?: string;
            args?: string[];
          }
        >;
      };
      for (const [serverKey, cfg] of Object.entries(parsed.mcpServers ?? {})) {
        const fullName = `${pluginName}_${serverKey}`;
        const url = (cfg.url || cfg.serverUrl || "").trim() || null;
        if (url) {
          out.push({
            source: "agy",
            name: fullName,
            transport: "http",
            url,
            command: null,
            args: [],
          });
          continue;
        }
        const cmd = cfg.command?.trim() || null;
        const args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
        if (!cmd) continue;
        // Skip Antigravity IDE-only UI sidecar viewers
        if (
          cmd === "agy-node" ||
          args.some((a) => /^sidecars[\\/]/i.test(a))
        ) {
          continue;
        }
        out.push({
          source: "agy",
          name: fullName,
          transport: "stdio",
          url: null,
          command: cmd,
          args,
        });
      }
    } catch {
      // ignore malformed plugin mcp_config.json
    }
  }
  return out;
}

/**
 * Safely discovers enabled MCP servers configured in `agy` (both standalone via
 * `agy mcp list` and plugin MCPs via `agy plugin list`) plus optional
 * `~/.agente-proactivo/mcp.json` without reading private credentials.
 */
export async function discoverLocalMcpServers(
  existing: McpServerState[],
  opts: { demoMode?: boolean } = {},
): Promise<DiscoveredMcpServer[]> {
  const existingNames = new Set(existing.map((s) => s.name.toLowerCase()));
  const existingUrls = new Set(
    existing.map((s) => s.url?.toLowerCase()).filter(Boolean) as string[],
  );

  const raw: Array<Omit<DiscoveredMcpServer, "alreadyImported">> = [];

  if (opts.demoMode) {
    raw.push({
      source: "agy",
      name: "rutina",
      transport: "http",
      url: "https://rutina.ezeo-cloud.workers.dev/mcp",
      command: null,
      args: [],
    });
  } else {
    if (Bun.which("agy")) {
      const [mcpRes, pluginRes] = await Promise.all([
        runCommand("agy", ["mcp", "list"], { timeoutMs: 10_000 }),
        runCommand("agy", ["plugin", "list"], { timeoutMs: 10_000 }),
      ]);
      if (mcpRes.exitCode === 0 && mcpRes.stdout) {
        raw.push(...parseAgyMcpListOutput(mcpRes.stdout));
      }
      if (pluginRes.exitCode === 0 && pluginRes.stdout) {
        const pluginNames = parseAgyPluginListOutput(pluginRes.stdout);
        raw.push(...readAgyPluginMcpConfigs(pluginNames));
      }
    }

    const customConfigPath = join(homedir(), ".agente-proactivo", "mcp.json");
    if (existsSync(customConfigPath)) {
      try {
        const parsed = JSON.parse(readFileSync(customConfigPath, "utf8")) as {
          mcpServers?: Record<
            string,
            { url?: string; serverUrl?: string; command?: string; args?: string[] }
          >;
        };
        for (const [name, cfg] of Object.entries(parsed.mcpServers ?? {})) {
          const url = cfg.url || cfg.serverUrl || null;
          if (url) {
            raw.push({
              source: "local",
              name,
              transport: "http",
              url,
              command: null,
              args: [],
            });
          } else if (cfg.command) {
            raw.push({
              source: "local",
              name,
              transport: "stdio",
              url: null,
              command: cfg.command,
              args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
            });
          }
        }
      } catch {
        // ignore malformed custom mcp.json
      }
    }
  }

  const dedup = new Map<string, DiscoveredMcpServer>();
  for (const item of raw) {
    const key = item.name.toLowerCase();
    if (dedup.has(key)) continue;
    const alreadyImported =
      existingNames.has(key) ||
      Boolean(item.url && existingUrls.has(item.url.toLowerCase()));
    dedup.set(key, { ...item, alreadyImported });
  }
  return Array.from(dedup.values());
}
