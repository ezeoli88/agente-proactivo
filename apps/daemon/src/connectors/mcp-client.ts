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

const READ_PREFIXES = [
  "get_",
  "list_",
  "read_",
  "search_",
  "query_",
  "find_",
  "fetch_",
  "describe_",
  "show_",
  "check_",
  "view_",
  "inspect_",
  "lookup_",
];

const READ_EXACT_TOKENS = new Set([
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
]);

const WRITE_KEYWORDS =
  /(?:^|_|-)(?:create|add|insert|write|save|set|update|edit|patch|put|post|delete|remove|drop|trash|purge|clear|send|reply|forward|log|record|move|rename|archive|cancel|approve|reject|click|type|fill|submit|navigate|open|close|run|exec|execute|eval|evaluate|mutate)(?:$|_|-)/i;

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
  if (WRITE_KEYWORDS.test(lower)) return false;
  if (READ_PREFIXES.some((p) => lower.startsWith(p))) return true;
  const parts = lower.split(/[_\-./]+/);
  return parts.some((part) => READ_EXACT_TOKENS.has(part));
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

/**
 * Parses tabular output from `agy mcp list`:
 * NAME  TYPE  STATUS  COMMAND/URL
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
    const [, name, rawType, , target] = m;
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
 * Safely discovers locally configured MCP servers via `agy mcp list` and optional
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
      const res = await runCommand("agy", ["mcp", "list"], { timeoutMs: 10_000 });
      if (res.exitCode === 0 && res.stdout) {
        raw.push(...parseAgyMcpListOutput(res.stdout));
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
              source: "claude",
              name,
              transport: "http",
              url,
              command: null,
              args: [],
            });
          } else if (cfg.command) {
            raw.push({
              source: "claude",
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
