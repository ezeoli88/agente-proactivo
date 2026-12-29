export type BotMood =
  | "idle"
  | "thinking"
  | "spawning"
  | "alert"
  | "success"
  | "paused";

export type SphereFinish = "obsidiana" | "porcelana" | "grafito" | "aurora";

export type ProviderId = "claude" | "codex" | "gemini" | "opencode";

export type EffortLevel = "low" | "medium" | "high" | "max";

export interface BotConfig {
  name: string;
  finish: SphereFinish;
  paused: boolean;
  provider: ProviderId;
  model: string;
  effort: EffortLevel;
  pollIntervalMs: number;
  tailscaleEnabled: boolean;
  remoteToken: string;
}

export interface RemoteAccessInfo {
  enabled: boolean;
  localUrl: string;
  tailscaleIp: string | null;
  tailscaleUrl: string | null;
  wsUrl: string | null;
  token: string;
}

export type WatchHealth = "ok" | "warn" | "err" | "unknown";

export interface WatchedTarget {
  id: string;
  repo: string; // owner/repo
  prNumber: number | null; // null = watch repo PRs generally
  localPath: string | null; // optional local clone path for isolated git worktrees
  status: WatchHealth;
  note: string;
  lastSha: string | null;
  lastCheckedAt: string | null;
  etag: string | null;
  createdAt: string;
}

export type ThreadStatus = "running" | "approval" | "done" | "error";

export interface ThreadStep {
  id: string;
  threadId: string;
  tool: string;
  arg: string;
  output: string;
  diffAdd?: number;
  diffDel?: number;
  status: "running" | "done" | "error";
  createdAt: string;
}

export interface ThreadChatEntry {
  id: string;
  threadId: string;
  role: "user" | "assistant" | "step";
  text: string;
  stepId?: string;
  createdAt: string;
}

export interface AgentThread {
  id: string;
  sessionId: string | null;
  title: string;
  repo: string | null;
  prNumber: number | null;
  provider: ProviderId;
  model: string;
  effort: EffortLevel;
  branch: string;
  worktreePath: string | null;
  status: ThreadStatus;
  pendingCmd: string | null;
  durationMs: number;
  createdAt: string;
  updatedAt: string;
  steps: ThreadStep[];
  chat: ThreadChatEntry[];
}

export interface DecisionCard {
  threadTitle: string;
  question: string;
  optionLabel: string;
  chosen: boolean;
  actionType: "spawn_fix" | "approve_thread" | "custom";
  payload?: Record<string, unknown>;
}

export interface OrchestratorMessage {
  id: string;
  role: "user" | "bot";
  text: string;
  followUpText?: string;
  threadId?: string;
  decisionCard?: DecisionCard;
  createdAt: string;
}

export interface DaemonSnapshot {
  config: BotConfig;
  mood: BotMood;
  remote: RemoteAccessInfo;
  availableClis: Record<string, boolean>;
  watched: WatchedTarget[];
  messages: OrchestratorMessage[];
  threads: AgentThread[];
}

export type DaemonEvent =
  | { type: "snapshot"; data: DaemonSnapshot }
  | { type: "config.updated"; data: BotConfig }
  | { type: "remote.updated"; data: RemoteAccessInfo }
  | { type: "mood.changed"; data: { mood: BotMood } }
  | { type: "watched.updated"; data: WatchedTarget[] }
  | { type: "orchestrator.message"; data: OrchestratorMessage }
  | { type: "orchestrator.message.updated"; data: OrchestratorMessage }
  | { type: "thread.created"; data: AgentThread }
  | { type: "thread.updated"; data: AgentThread }
  | { type: "notification"; data: { title: string; body: string; threadId?: string } };
