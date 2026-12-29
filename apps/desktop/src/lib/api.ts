import type {
  AgentThread,
  BotConfig,
  BotMood,
  DaemonEvent,
  DaemonSnapshot,
  EffortLevel,
  OrchestratorMessage,
  ProviderId,
  RemoteAccessInfo,
  WatchedTarget,
} from "@agente-proactivo/shared";

const DEFAULT_BASE_URL = "http://127.0.0.1:3742";
const STORAGE_URL_KEY = "agente_proactivo_daemon_url";
const STORAGE_TOKEN_KEY = "agente_proactivo_remote_token";

export function getDaemonConnection(): { baseUrl: string; token: string } {
  const baseUrl =
    (typeof localStorage !== "undefined" &&
      localStorage.getItem(STORAGE_URL_KEY)) ||
    DEFAULT_BASE_URL;
  const token =
    (typeof localStorage !== "undefined" &&
      localStorage.getItem(STORAGE_TOKEN_KEY)) ||
    "";
  return { baseUrl: baseUrl.replace(/\/+$/, ""), token };
}

export function setDaemonConnection(baseUrl: string, token: string): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(
    STORAGE_URL_KEY,
    baseUrl.trim().replace(/\/+$/, "") || DEFAULT_BASE_URL,
  );
  localStorage.setItem(STORAGE_TOKEN_KEY, token.trim());
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const { baseUrl, token } = getDaemonConnection();
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type") && init?.body) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(body || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export const daemonApi = {
  getSnapshot: () => request<DaemonSnapshot>("/api/snapshot"),

  updateConfig: (patch: Partial<BotConfig>) =>
    request<{ config: BotConfig; remote: RemoteAccessInfo }>("/api/config", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  rotateToken: () =>
    request<{ config: BotConfig; remote: RemoteAccessInfo }>(
      "/api/config/rotate-token",
      { method: "POST" },
    ),

  setMood: (mood: BotMood) =>
    request<{ mood: BotMood }>("/api/mood", {
      method: "POST",
      body: JSON.stringify({ mood }),
    }),

  addWatched: (spec: string, localPath?: string) =>
    request<WatchedTarget>("/api/watched", {
      method: "POST",
      body: JSON.stringify({ spec, localPath: localPath || null }),
    }),

  removeWatched: (id: string) =>
    request<{ ok: boolean }>(`/api/watched/${id}`, { method: "DELETE" }),

  scanNow: () =>
    request<{ scanned: number; changes: number; skippedGhMissing: boolean }>(
      "/api/watched/scan",
      { method: "POST" },
    ),

  sendOrchestratorMessage: (text: string) =>
    request<{
      userMessage: OrchestratorMessage;
      ackMessage: OrchestratorMessage;
      thread: AgentThread;
    }>("/api/orchestrator/messages", {
      method: "POST",
      body: JSON.stringify({ text }),
    }),

  triggerDecision: (messageId: string) =>
    request<OrchestratorMessage>(`/api/orchestrator/decisions/${messageId}`, {
      method: "POST",
    }),

  simulateProactiveEvent: () =>
    request<{ ok: boolean }>("/api/orchestrator/simulate", { method: "POST" }),

  createThread: (title?: string) =>
    request<AgentThread>("/api/threads", {
      method: "POST",
      body: JSON.stringify({ title }),
    }),

  updateThread: (
    id: string,
    patch: Partial<{
      provider: ProviderId;
      model: string;
      effort: EffortLevel;
      status: "running" | "done";
      title: string;
    }>,
  ) =>
    request<AgentThread>(`/api/threads/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  sendThreadMessage: (
    id: string,
    text: string,
    override?: { provider?: ProviderId; model?: string; effort?: EffortLevel },
  ) =>
    request<AgentThread>(`/api/threads/${id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text, ...override }),
    }),

  approveThread: (id: string) =>
    request<AgentThread>(`/api/threads/${id}/approve`, { method: "POST" }),

  rejectThread: (id: string) =>
    request<AgentThread>(`/api/threads/${id}/reject`, { method: "POST" }),
};

export function connectDaemonStream(
  onEvent: (event: DaemonEvent) => void,
  onStatus: (connected: boolean) => void,
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const open = () => {
    if (closed) return;
    const { baseUrl, token } = getDaemonConnection();
    const wsUrl = baseUrl.replace(/^http/, "ws") + "/ws" + (token ? `?token=${encodeURIComponent(token)}` : "");

    try {
      ws = new WebSocket(wsUrl);
    } catch {
      onStatus(false);
      scheduleReconnect();
      return;
    }

    ws.onopen = () => onStatus(true);
    ws.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as DaemonEvent;
        onEvent(parsed);
      } catch {
        // ignore ping/pong
      }
    };
    ws.onerror = () => {
      onStatus(false);
    };
    ws.onclose = () => {
      onStatus(false);
      if (!closed) scheduleReconnect();
    };
  };

  const scheduleReconnect = () => {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(open, 2000);
  };

  open();

  return () => {
    closed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    ws?.close();
  };
}
