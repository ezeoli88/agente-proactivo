import type { AlertInteraction, ProactivityState } from "./proactivity";
import type { Mission } from "./missions";
import type { PreferenceState } from "./preferences";

export type BotMood =
  | "idle"
  | "thinking"
  | "spawning"
  | "alert"
  | "success"
  | "paused";

export type SphereFinish = "obsidiana" | "porcelana" | "grafito" | "aurora";

export type ThemeMode = "dark" | "light" | "system";

export type ProviderId = "claude" | "codex" | "agy" | "opencode";

export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max" | "ultra";

export type SurfaceId = "desktop" | "web" | "android" | "system";

export interface ModelOption {
  id: string;
  label: string;
  hint?: string;
  supportedEfforts: EffortLevel[];
  defaultEffort?: EffortLevel;
  /** Optional per-effort CLI model slug override (e.g. agy variant slugs) */
  effortModelIds?: Partial<Record<EffortLevel, string>>;
}

export interface ProviderModelCatalog {
  provider: ProviderId;
  models: ModelOption[];
  defaultModel: string;
  source: "live" | "cache" | "fallback";
  updatedAt: string;
  error?: string;
}

export type ModelCatalogMap = Record<ProviderId, ProviderModelCatalog>;

export interface BotConfig {
  name: string;
  finish: SphereFinish;
  theme: ThemeMode;
  paused: boolean;
  provider: ProviderId;
  model: string;
  effort: EffortLevel;
  threadUseMainModel: boolean;
  threadProvider: ProviderId;
  threadModel: string;
  threadEffort: EffortLevel;
  pollIntervalMs: number;
  maxConcurrentThreads: number;
  dailyBudgetUsd: number; // 0 = unlimited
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
  mobileInstallUrl: string | null;
  pairDeepLink: string | null;
  apkAvailable: boolean;
  apkSizeBytes: number | null;
  apkUpdatedAt: string | null;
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

export type ThreadStatus = "running" | "approval" | "done" | "error" | "cancelled";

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
  goalId: string | null;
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

export type DecisionCardBrand = "gmail" | "calendar" | "mcp" | "github";

export interface DecisionCard {
  threadTitle: string;
  question: string;
  optionLabel: string;
  rejectLabel?: string;
  detailLines?: string[];
  brand?: DecisionCardBrand;
  chosen: boolean;
  rejected?: boolean;
  executing?: boolean;
  resultStatus?: "ok" | "error";
  resultSummary?: string;
  resultUrl?: string;
  actionType:
    | "spawn_fix"
    | "approve_thread"
    | "approve_action"
    | "add_task"
    | "create_draft"
    | "custom";
  payload?: Record<string, unknown>;
}

export interface UiGmailCard {
  type: "gmail";
  status?: "draft" | "pending" | "sent" | "inbox" | "summary";
  to?: string;
  from?: string;
  subject: string;
  body?: string;
  date?: string;
  url?: string;
}

export interface UiCalendarCard {
  type: "calendar";
  status?: "upcoming" | "pending" | "created" | "updated" | "deleted";
  title: string;
  start: string;
  end?: string;
  allDay?: boolean;
  location?: string;
  attendees?: string[];
  meetLink?: string;
  calendarName?: string;
  notes?: string;
}

export interface UiSearchItem {
  title: string;
  price?: string;
  originalPrice?: string;
  subtitle?: string;
  source?: string;
  badge?: string;
  url?: string;
  image?: string;
}

export interface UiSearchCard {
  type: "search";
  title?: string;
  source?: string;
  query?: string;
  items: UiSearchItem[];
}

export interface UiMetricItem {
  label: string;
  value: string;
  delta?: string;
  tone?: "neutral" | "ok" | "warn" | "err";
}

export interface UiMetricsCard {
  type: "metrics";
  title: string;
  subtitle?: string;
  icon?: "health" | "finance" | "dev" | "calendar" | "gmail" | "spark";
  metrics: UiMetricItem[];
}

export interface UiWidgetCard {
  type: "widget";
  title?: string;
  html: string;
  height?: number;
}

export type UiCard =
  | UiGmailCard
  | UiCalendarCard
  | UiSearchCard
  | UiMetricsCard
  | UiWidgetCard;

export interface OrchestratorActionResult {
  action: string;
  ok: boolean;
  label: string;
  detail?: string;
}

export interface MobileInstallCard {
  tailscaleEnabled: boolean;
  tailscaleUrl: string | null;
  mobileInstallUrl: string | null;
  pairDeepLink: string | null;
  apkAvailable: boolean;
  apkSizeBytes: number | null;
  building?: boolean;
}

export interface GitHubRepoSummary {
  nameWithOwner: string;
  name: string;
  isPrivate: boolean;
  isArchived: boolean;
  pushedAt: string | null;
}

export interface GitHubProfile {
  authenticated: boolean;
  login: string | null;
  name: string | null;
  repos: GitHubRepoSummary[];
  refreshedAt: string | null;
}

export interface OrchestratorMessage {
  id: string;
  role: "user" | "bot";
  text: string;
  followUpText?: string;
  threadId?: string;
  goalId?: string;
  surface?: SurfaceId;
  decisionCard?: DecisionCard;
  actions?: OrchestratorActionResult[];
  mobileCard?: MobileInstallCard;
  cards?: UiCard[];
  createdAt: string;
}

// ==================== BLOCK 2: MEMORY & DREAMING ====================

export type MemoryFileName =
  | "AGENTS.md"
  | "projects.md"
  | "personal.md"
  | "routines.md"
  | "preferences.md"
  | "feedback.md";

export interface MemoryFile {
  name: MemoryFileName;
  title: string;
  description: string;
  content: string;
  updatedAt: string;
}

export interface MemorySignal {
  id: string;
  kind:
    | "approval"
    | "rejection"
    | "thread_outcome"
    | "goal_update"
    | "task_update"
    | "connector_event"
    | "user_note";
  summary: string;
  detail: string;
  processed: boolean;
  createdAt: string;
}

// ==================== BLOCK 3: SCHEDULES ====================

export type ScheduleKind = "cron" | "once";
export type ScheduleOrigin = "user" | "agent" | "system";
export type ScheduleAction =
  | "inbox_task"
  | "orchestrator_prompt"
  | "dreaming"
  | "github_scan"
  | "daily_briefing"
  | "connector_sync";

export interface AgentSchedule {
  id: string;
  title: string;
  kind: ScheduleKind;
  action: ScheduleAction;
  prompt: string;
  cronExpr: string | null; // 5-field cron (min hour dom mon dow) for kind="cron"
  nextRunAt: string | null; // ISO timestamp
  enabled: boolean;
  createdBy: ScheduleOrigin;
  goalId: string | null;
  lastRunAt: string | null;
  lastStatus: "ok" | "error" | null;
  createdAt: string;
}

// ==================== BLOCK 4: GOALS, LIFE DOMAINS & PERSONAL INBOX ====================

export type LifeDomain =
  | "dev"
  | "personal"
  | "salud"
  | "finanzas"
  | "hogar"
  | "aprendizaje";

export type GoalStatus = "active" | "paused" | "completed";

export interface AgentGoal {
  id: string;
  title: string;
  description: string;
  successCriteria: string;
  domain: LifeDomain;
  repo: string | null;
  status: GoalStatus;
  progressNote: string;
  cadenceMinutes: number; // 0 = manual/event-driven
  lastCheckedAt: string | null;
  nextCheckAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type TaskPriority = "low" | "normal" | "high";
export type TaskStatus = "open" | "done" | "snoozed";
export type TaskSource = "user" | "agent" | "gmail" | "calendar";

export interface PersonalTask {
  id: string;
  title: string;
  notes: string;
  domain: LifeDomain;
  priority: TaskPriority;
  status: TaskStatus;
  dueAt: string | null;
  source: TaskSource;
  sourceRef: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

// ==================== BLOCK 4B: CONNECTORS, MCP BRIDGE & APPROVALS ====================

export type ConnectorId = "gcalendar" | "gmail";
export type ConnectorTransport = "agy_plugin";
export type ConnectorHealth = "ok" | "warn" | "err" | "disabled" | "syncing";

export interface ConnectorConfig {
  icsUrl?: string | null;
  mcpServerId?: string | null;
  lookaheadDays?: number;
  gmailQuery?: string;
  accountHint?: string | null;
}

export interface ConnectorState {
  id: ConnectorId;
  name: string;
  description: string;
  enabled: boolean;
  transport: ConnectorTransport;
  status: ConnectorHealth;
  syncIntervalMs: number;
  lastSyncAt: string | null;
  lastError: string | null;
  summary: string;
  config: ConnectorConfig;
}

export type McpTransport = "http" | "stdio";

export interface McpToolInfo {
  name: string;
  description: string;
  readOnlyHint: boolean;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerState {
  id: string;
  name: string;
  transport: McpTransport;
  url: string | null;
  command: string | null;
  args: string[];
  headers: Record<string, string>;
  enabled: boolean;
  autoApproveReadOnly: boolean;
  status: ConnectorHealth;
  tools: McpToolInfo[];
  lastSyncAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface DiscoveredMcpServer {
  source: "agy" | "local";
  name: string;
  transport: McpTransport;
  url: string | null;
  command: string | null;
  args: string[];
  alreadyImported: boolean;
}

export interface CalendarEventSummary {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  attendees: string[];
  meetLink: string | null;
  calendarName: string | null;
}

export interface CalendarConflict {
  eventA: string;
  eventB: string;
  overlapStart: string;
}

export interface GmailMessageSummary {
  id: string;
  threadId: string | null;
  from: string;
  subject: string;
  snippet: string;
  date: string;
  unread: boolean;
  important: boolean;
  needsReply: boolean;
  reason?: string | null;
}

export interface PersonalContextSnapshot {
  calendar: {
    events: CalendarEventSummary[];
    conflicts: CalendarConflict[];
    syncedAt: string | null;
  };
  gmail: {
    messages: GmailMessageSummary[];
    unreadCount: number;
    syncedAt: string | null;
  };
}

export type PendingActionKind =
  | "gcalendar_create"
  | "gcalendar_update"
  | "gcalendar_delete"
  | "gmail_send"
  | "gmail_reply"
  | "mcp_call";

export type PendingActionStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "executed"
  | "error";

export interface PendingAction {
  id: string;
  kind: PendingActionKind;
  title: string;
  summary: string;
  payload: Record<string, unknown>;
  status: PendingActionStatus;
  resultText: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

// ==================== BLOCK 5: OBSERVABILITY & RUNTIME ====================

export type TraceKind =
  | "orchestrator"
  | "thread"
  | "goal_review"
  | "schedule"
  | "dreaming"
  | "approval"
  | "connector"
  | "briefing";

export type TraceTrigger =
  | "mission"
  | "user"
  | "github"
  | "schedule"
  | "subagent"
  | "goal"
  | "connector"
  | "briefing"
  | "manual";

export type TraceStatus =
  | "running"
  | "ok"
  | "error"
  | "cancelled"
  | "interrupted";

export interface RunTrace {
  id: string;
  kind: TraceKind;
  trigger: TraceTrigger;
  surface: SurfaceId;
  provider: ProviderId | null;
  model: string | null;
  effort: EffortLevel | null;
  threadId: string | null;
  goalId: string | null;
  scheduleId: string | null;
  status: TraceStatus;
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  summary: string;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface QueuedMessageItem {
  id: string;
  text: string;
  createdAt: string;
}

export interface RuntimeState {
  orchestratorBusy: boolean;
  activityLabel?: string | null;
  orchestratorQueueLength: number;
  queuedOrchestratorMessages: QueuedMessageItem[];
  activeThreadIds: string[];
  queuedThreadCounts: Record<string, number>;
  queuedThreadMessages: Record<string, QueuedMessageItem[]>;
  dreamingActive: boolean;
  pendingMemorySignals: number;
  lastDreamAt: string | null;
  todayCostUsd: number;
}

export interface DaemonSnapshot {
  missions: Mission[];
  proactivity: ProactivityState;
  preferences?: PreferenceState;
  config: BotConfig;
  mood: BotMood;
  remote: RemoteAccessInfo;
  availableClis: Record<string, boolean>;
  models: ModelCatalogMap;
  runtime: RuntimeState;
  watched: WatchedTarget[];
  goals: AgentGoal[];
  tasks: PersonalTask[];
  schedules: AgentSchedule[];
  memory: MemoryFile[];
  connectors: ConnectorState[];
  mcpServers: McpServerState[];
  personalContext: PersonalContextSnapshot;
  pendingActions: PendingAction[];
  traces: RunTrace[];
  messages: OrchestratorMessage[];
  threads: AgentThread[];
}

export type NotificationKind =
  | "automation"
  | "commitment"
  | "digest"
  | "approval"
  | "schedule"
  | "task_due"
  | "goal"
  | "briefing"
  | "calendar"
  | "gmail"
  | "github"
  | "system";

export interface AgentNotification {
  interaction?: AlertInteraction;
  id: number;
  title: string;
  body: string;
  kind: NotificationKind;
  threadId?: string;
  createdAt: string;
}

export type DaemonEvent =
  | { type: "mission.updated"; data: Mission }
  | { type: "proactivity.updated"; data: ProactivityState }
  | { type: "preferences.updated"; data: PreferenceState }
  | { type: "snapshot"; data: DaemonSnapshot }
  | { type: "config.updated"; data: BotConfig }
  | { type: "remote.updated"; data: RemoteAccessInfo }
  | { type: "mood.changed"; data: { mood: BotMood } }
  | { type: "models.updated"; data: ModelCatalogMap }
  | { type: "runtime.updated"; data: RuntimeState }
  | { type: "watched.updated"; data: WatchedTarget[] }
  | { type: "goals.updated"; data: AgentGoal[] }
  | { type: "tasks.updated"; data: PersonalTask[] }
  | { type: "schedules.updated"; data: AgentSchedule[] }
  | { type: "memory.updated"; data: MemoryFile[] }
  | { type: "connectors.updated"; data: ConnectorState[] }
  | { type: "mcp.updated"; data: McpServerState[] }
  | { type: "personalContext.updated"; data: PersonalContextSnapshot }
  | { type: "approvals.updated"; data: PendingAction[] }
  | { type: "trace.updated"; data: RunTrace }
  | { type: "orchestrator.message"; data: OrchestratorMessage }
  | { type: "orchestrator.message.updated"; data: OrchestratorMessage }
  | { type: "orchestrator.stream"; data: { text: string; done: boolean } }
  | { type: "thread.created"; data: AgentThread }
  | { type: "thread.updated"; data: AgentThread }
  | { type: "thread.stream"; data: { threadId: string; text: string; done: boolean } }
  | {
      type: "notification";
      data: {
        interaction?: AlertInteraction;
        id?: number;
        title: string;
        body: string;
        kind?: NotificationKind;
        threadId?: string;
        createdAt?: string;
      };
    };
