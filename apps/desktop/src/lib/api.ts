import type {
  AgentGoal,
  AgentSchedule,
  AgentThread,
  BotConfig,
  ConnectorConfig,
  ConnectorId,
  ConnectorState,
  ConnectorTransport,
  DaemonEvent,
  DaemonSnapshot,
  DiscoveredMcpServer,
  EffortLevel,
  GoalStatus,
  LifeDomain,
  McpServerState,
  McpTransport,
  MemoryFile,
  MemoryFileName,
  ModelCatalogMap,
  OrchestratorMessage,
  PendingAction,
  PersonalContextSnapshot,
  PersonalTask,
  ProviderId,
  RemoteAccessInfo,
  RuntimeState,
  ScheduleAction,
  ScheduleKind,
  SurfaceId,
  TaskPriority,
  TaskStatus,
  WatchedTarget,
} from "@agente-proactivo/shared";

import {
  getAndroidPairingConfig,
  isAndroidApp,
  saveAndroidPairingConfig,
} from "./androidBridge";

const DEFAULT_BASE_URL = "http://127.0.0.1:3742";
const STORAGE_URL_KEY = "agente_proactivo_daemon_url";
const STORAGE_TOKEN_KEY = "agente_proactivo_remote_token";

function detectClientSurface(): SurfaceId {
  if (isAndroidApp()) {
    return "android";
  }
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    return "desktop";
  }
  return "web";
}

export function getDaemonConnection(): { baseUrl: string; token: string } {
  const androidCfg = getAndroidPairingConfig();
  if (androidCfg?.url) {
    return { baseUrl: androidCfg.url, token: androidCfg.token };
  }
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
  const cleanUrl = baseUrl.trim().replace(/\/+$/, "") || DEFAULT_BASE_URL;
  const cleanToken = token.trim();
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_URL_KEY, cleanUrl);
    localStorage.setItem(STORAGE_TOKEN_KEY, cleanToken);
  }
  saveAndroidPairingConfig(cleanUrl, cleanToken);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const { baseUrl, token } = getDaemonConnection();
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type") && init?.body) {
    headers.set("Content-Type", "application/json");
  }
  headers.set("X-Agente-Surface", detectClientSurface());
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let message = body || `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(body) as { error?: string };
      if (parsed?.error) message = parsed.error;
    } catch {
      // plain text error
    }
    throw new Error(message);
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

  refreshModels: () =>
    request<{ models: ModelCatalogMap; config: BotConfig }>(
      "/api/models/refresh",
      { method: "POST" },
    ),

  killSwitch: () =>
    request<{
      cancelledThreads: number;
      droppedQueued: number;
      config: BotConfig;
    }>("/api/runtime/kill-switch", { method: "POST" }),

  resumeRuntime: () =>
    request<{ config: BotConfig; runtime: RuntimeState }>("/api/runtime/resume", {
      method: "POST",
    }),

  cancelQueuedOrchestratorMessage: (id: string) =>
    request<{ ok: boolean; runtime: RuntimeState }>(
      `/api/runtime/queue/orchestrator/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),

  cancelQueuedThreadMessage: (threadId: string, id: string) =>
    request<{ ok: boolean; runtime: RuntimeState }>(
      `/api/runtime/queue/threads/${encodeURIComponent(threadId)}/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),

  // Goals
  createGoal: (input: {
    title: string;
    description?: string;
    successCriteria?: string;
    domain?: LifeDomain;
    repo?: string | null;
    cadenceMinutes?: number;
  }) =>
    request<AgentGoal>("/api/goals", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateGoal: (
    id: string,
    patch: Partial<{
      title: string;
      description: string;
      successCriteria: string;
      domain: LifeDomain;
      repo: string | null;
      status: GoalStatus;
      progressNote: string;
      cadenceMinutes: number;
    }>,
  ) =>
    request<AgentGoal>(`/api/goals/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteGoal: (id: string) =>
    request<{ ok: boolean }>(`/api/goals/${id}`, { method: "DELETE" }),

  runGoal: (id: string) =>
    request<{ ok: boolean; goal: AgentGoal }>(`/api/goals/${id}/run`, {
      method: "POST",
    }),

  // Personal Inbox Tasks
  createTask: (input: {
    title: string;
    notes?: string;
    domain?: LifeDomain;
    priority?: TaskPriority;
    dueAt?: string | null;
  }) =>
    request<PersonalTask>("/api/tasks", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateTask: (
    id: string,
    patch: Partial<{
      title: string;
      notes: string;
      domain: LifeDomain;
      priority: TaskPriority;
      status: TaskStatus;
      dueAt: string | null;
    }>,
  ) =>
    request<PersonalTask>(`/api/tasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteTask: (id: string) =>
    request<{ ok: boolean }>(`/api/tasks/${id}`, { method: "DELETE" }),

  // Connectors & Briefings
  updateConnector: (
    id: ConnectorId,
    patch: Partial<{
      enabled: boolean;
      transport: ConnectorTransport;
      syncIntervalMs: number;
      config: Partial<ConnectorConfig>;
    }>,
  ) =>
    request<ConnectorState>(`/api/connectors/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  syncConnector: (id: ConnectorId) =>
    request<{
      connector: ConnectorState | null;
      personalContext: PersonalContextSnapshot;
    }>(`/api/connectors/${id}/sync`, { method: "POST" }),

  syncAllConnectors: () =>
    request<{
      connectors: ConnectorState[];
      personalContext: PersonalContextSnapshot;
    }>("/api/connectors/sync-all", { method: "POST" }),

  runBriefingNow: () =>
    request<{ ok: boolean }>("/api/connectors/briefing", { method: "POST" }),

  // MCP Bridge
  createMcpServer: (input: {
    name: string;
    transport: McpTransport;
    url?: string | null;
    command?: string | null;
    args?: string[];
    autoApproveReadOnly?: boolean;
  }) =>
    request<McpServerState>("/api/mcp", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateMcpServer: (
    id: string,
    patch: Partial<{
      name: string;
      url: string | null;
      command: string | null;
      args: string[];
      enabled: boolean;
      autoApproveReadOnly: boolean;
    }>,
  ) =>
    request<McpServerState>(`/api/mcp/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteMcpServer: (id: string) =>
    request<{ ok: boolean }>(`/api/mcp/${id}`, { method: "DELETE" }),

  refreshMcpServer: (id: string) =>
    request<McpServerState>(`/api/mcp/${id}/refresh`, { method: "POST" }),

  discoverMcpServers: () =>
    request<{ discovered: DiscoveredMcpServer[] }>("/api/mcp/discover", {
      method: "POST",
    }),

  syncAgyMcpServers: () =>
    request<{ servers: McpServerState[] }>("/api/mcp/sync-agy", {
      method: "POST",
    }),

  importMcpServer: (entry: {
    name: string;
    transport: McpTransport;
    url?: string | null;
    command?: string | null;
    args?: string[];
  }) =>
    request<McpServerState>("/api/mcp/import", {
      method: "POST",
      body: JSON.stringify(entry),
    }),

  // Approvals
  approvePendingAction: (id: string) =>
    request<PendingAction>(`/api/approvals/${id}/approve`, { method: "POST" }),

  rejectPendingAction: (id: string) =>
    request<PendingAction>(`/api/approvals/${id}/reject`, { method: "POST" }),

  // Schedules
  createSchedule: (input: {
    title: string;
    kind?: ScheduleKind;
    action?: ScheduleAction;
    prompt?: string;
    cronExpr?: string | null;
    runAt?: string | null;
    goalId?: string | null;
  }) =>
    request<AgentSchedule>("/api/schedules", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateSchedule: (
    id: string,
    patch: Partial<{
      title: string;
      prompt: string;
      cronExpr: string | null;
      enabled: boolean;
    }>,
  ) =>
    request<AgentSchedule>(`/api/schedules/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteSchedule: (id: string) =>
    request<{ ok: boolean }>(`/api/schedules/${id}`, { method: "DELETE" }),

  runSchedule: (id: string) =>
    request<AgentSchedule>(`/api/schedules/${id}/run`, { method: "POST" }),

  // Memory & Dreaming
  saveMemoryFile: (name: MemoryFileName, content: string) =>
    request<MemoryFile>(`/api/memory/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: JSON.stringify({ content }),
    }),

  runDreaming: () =>
    request<{
      updatedFiles: MemoryFileName[];
      processedSignals: number;
      skipped: boolean;
      summary: string;
      memory: MemoryFile[];
      runtime: RuntimeState;
    }>("/api/memory/dream", { method: "POST" }),

  // Watched repos/PRs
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

  // Orchestrator
  sendOrchestratorMessage: (text: string) =>
    request<{
      queued: boolean;
      queueId: string | null;
      userMessage: OrchestratorMessage | null;
      replyMessage: OrchestratorMessage | null;
      thread: AgentThread | null;
      threads: AgentThread[];
    }>("/api/orchestrator/messages", {
      method: "POST",
      body: JSON.stringify({ text }),
    }),

  triggerDecision: (messageId: string) =>
    request<OrchestratorMessage>(`/api/orchestrator/decisions/${messageId}`, {
      method: "POST",
    }),

  rejectDecision: (messageId: string) =>
    request<OrchestratorMessage>(
      `/api/orchestrator/decisions/${messageId}/reject`,
      { method: "POST" },
    ),

  // Threads
  createThread: (title?: string, goalId?: string | null) =>
    request<AgentThread>("/api/threads", {
      method: "POST",
      body: JSON.stringify({ title, goalId }),
    }),

  updateThread: (
    id: string,
    patch: Partial<{
      provider: ProviderId;
      model: string;
      effort: EffortLevel;
      status: "running" | "done" | "cancelled";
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

  cancelThread: (id: string) =>
    request<AgentThread>(`/api/threads/${id}/cancel`, { method: "POST" }),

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
    const wsUrl =
      baseUrl.replace(/^http/, "ws") +
      "/ws" +
      (token ? `?token=${encodeURIComponent(token)}` : "");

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
