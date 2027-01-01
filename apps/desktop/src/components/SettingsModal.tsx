import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  effortLabel,
  findModelOption,
  type AgentGoal,
  type AgentSchedule,
  type BotConfig,
  type ConnectorConfig,
  type ConnectorId,
  type ConnectorState,
  type ConnectorTransport,
  type DiscoveredMcpServer,
  type EffortLevel,
  type GoalStatus,
  type LifeDomain,
  type McpServerState,
  type McpTransport,
  type MemoryFile,
  type MemoryFileName,
  type Mission,
  type ModelCatalogMap,
  type PersonalContextSnapshot,
  type PersonalTask,
  type PreferenceState,
  type ProactivityState,
  type ProviderId,
  type RemoteAccessInfo,
  type RunTrace,
  type RuntimeState,
  type ScheduleKind,
  type SphereFinish,
  type TaskPriority,
  type TaskStatus,
  type ThemeMode,
  type WatchedTarget,
} from "@agente-proactivo/shared";
import { isAndroidApp, openAndroidPairingScreen } from "../lib/androidBridge";
import { getDaemonConnection, setDaemonConnection } from "../lib/api";
import { setSphereVisible, useSphereVisible } from "../lib/sphere";
import { isTauriEnv } from "../lib/tauri";
import type { MissionEntry } from "./MissionsDialog";
import { PickerStrip } from "./PickerStrip";
import { QrCodeSvg } from "./QrCodeSvg";
import { ContextSettingsSection } from "./settings/ContextSettingsSection";
import { LifeSettingsSection } from "./settings/LifeSettingsSection";
import { MemorySettingsSection } from "./settings/MemorySettingsSection";
import "./settings.css";

const ProactivityPane = lazy(() =>
  import("./ProactivityPane").then((m) => ({ default: m.ProactivityPane })),
);

export type SettingsSectionId =
  | "general"
  | "modelos"
  | "vida"
  | "proactividad"
  | "memoria"
  | "contexto"
  | "conexion";

export interface SettingsModalProps {
  config: BotConfig;
  connected: boolean;
  isMobileViewport: boolean;
  models: ModelCatalogMap;
  runtime: RuntimeState;
  remote: RemoteAccessInfo;
  availableClis: Record<string, boolean>;
  missions: Mission[];
  proactivity?: ProactivityState;
  preferences?: PreferenceState;
  watched: WatchedTarget[];
  goals: AgentGoal[];
  tasks: PersonalTask[];
  schedules: AgentSchedule[];
  memory: MemoryFile[];
  connectors: ConnectorState[];
  mcpServers: McpServerState[];
  personalContext: PersonalContextSnapshot;
  traces: RunTrace[];
  initialSection?: SettingsSectionId;
  onClose: () => void;
  onUpdateConfig: (patch: Partial<BotConfig>) => void;
  onKillSwitch: () => void;
  onResumeRuntime: () => void;
  onRefreshModels: () => Promise<void>;
  onRotateToken: () => void;
  onReconnect: () => void;
  onOpenMissions: (entry: MissionEntry) => void;
  onOpenPlanning: (mode: "day" | "report") => void;
  onAddWatched: (spec: string, localPath?: string) => void;
  onRemoveWatched: (id: string) => void;
  onScanNow: () => Promise<void>;
  onAskRepo: (repo: string, prNumber: number | null) => void;
  onAskPrompt: (prompt: string) => void;
  onCreateGoal: (input: {
    title: string;
    successCriteria?: string;
    domain?: LifeDomain;
    repo?: string | null;
    cadenceMinutes?: number;
  }) => Promise<void>;
  onUpdateGoal: (id: string, patch: { status?: GoalStatus }) => Promise<void>;
  onDeleteGoal: (id: string) => Promise<void>;
  onRunGoal: (id: string) => Promise<void>;
  onCreateTask: (input: {
    title: string;
    domain?: LifeDomain;
    priority?: TaskPriority;
    dueAt?: string | null;
  }) => Promise<void>;
  onUpdateTask: (
    id: string,
    patch: Partial<{ status: TaskStatus; priority: TaskPriority }>,
  ) => Promise<void>;
  onDeleteTask: (id: string) => Promise<void>;
  onUpdateConnector: (
    id: ConnectorId,
    patch: Partial<{
      enabled: boolean;
      transport: ConnectorTransport;
      syncIntervalMs: number;
      config: Partial<ConnectorConfig>;
    }>,
  ) => Promise<void>;
  onSyncConnector: (id: ConnectorId) => Promise<void>;
  onSyncAllConnectors: () => Promise<void>;
  onRunBriefingNow: () => Promise<void>;
  onCreateMcpServer: (input: {
    name: string;
    transport: McpTransport;
    url?: string | null;
    command?: string | null;
    args?: string[];
  }) => Promise<void>;
  onUpdateMcpServer: (
    id: string,
    patch: Partial<{ enabled: boolean; autoApproveReadOnly: boolean }>,
  ) => Promise<void>;
  onDeleteMcpServer: (id: string) => Promise<void>;
  onRefreshMcpServer: (id: string) => Promise<void>;
  onSyncAgyMcpServers: () => Promise<void>;
  onDiscoverMcpServers: () => Promise<DiscoveredMcpServer[]>;
  onImportMcpServer: (entry: DiscoveredMcpServer) => Promise<void>;
  onCreateSchedule: (input: {
    title: string;
    prompt: string;
    kind: ScheduleKind;
    cronExpr?: string | null;
    runAt?: string | null;
  }) => Promise<void>;
  onToggleSchedule: (id: string, enabled: boolean) => Promise<void>;
  onDeleteSchedule: (id: string) => Promise<void>;
  onRunSchedule: (id: string) => Promise<void>;
  onSaveMemory: (name: MemoryFileName, content: string) => Promise<void>;
  onRunDreaming: () => Promise<string>;
}

const FINISH_OPTIONS: Array<{
  id: SphereFinish;
  label: string;
  desc: string;
  gradient: string;
}> = [
  {
    id: "obsidiana",
    label: "Obsidiana",
    desc: "Negro mate profundo",
    gradient: "radial-gradient(circle at 32% 28%, #474752 0%, #1c1c21 56%, #0d0d10 100%)",
  },
  {
    id: "porcelana",
    label: "Porcelana",
    desc: "Blanco cerámico suave",
    gradient: "radial-gradient(circle at 32% 28%, #ffffff 0%, #f1efe9 58%, #d6d3cb 100%)",
  },
  {
    id: "grafito",
    label: "Grafito",
    desc: "Gris metálico sobrio",
    gradient: "radial-gradient(circle at 32% 28%, #6c6c78 0%, #3a3a42 58%, #212127 100%)",
  },
  {
    id: "aurora",
    label: "Aurora",
    desc: "Azul cristal líquido",
    gradient: "radial-gradient(circle at 32% 28%, #f0f7ff 0%, #7cb7f0 55%, #2a6bb8 100%)",
  },
];

const THEME_OPTIONS: Array<{ id: ThemeMode; label: string; desc: string }> = [
  { id: "dark", label: "Oscuro", desc: "Superficies oscuras de alto contraste" },
  { id: "light", label: "Claro", desc: "Interfaz luminosa para entornos con luz" },
  { id: "system", label: "Sistema", desc: "Sigue la apariencia del dispositivo" },
];

interface SectionMeta {
  id: SettingsSectionId;
  group: "PREFERENCIAS" | "AGENTE" | "SISTEMA";
  label: string;
  subtitle: string;
  keywords: string;
  icon: ReactNode;
}

const SECTIONS: SectionMeta[] = [
  {
    id: "general",
    group: "PREFERENCIAS",
    label: "General",
    subtitle:
      "Configura la identidad del agente, el tema visual, el acabado de la esfera y el comportamiento de la aplicación.",
    keywords: "nombre bot identidad tema oscuro claro sistema aspecto esfera acabado flotante pausa kill switch",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    ),
  },
  {
    id: "modelos",
    group: "PREFERENCIAS",
    label: "Modelos y límites",
    subtitle:
      "Define el proveedor, modelo y nivel de esfuerzo por defecto para el orquestador y los hilos, además de los límites de uso.",
    keywords: "modelo proveedor esfuerzo claude codex gemini hilos simultaneos presupuesto limite diario usd gobernanza",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z" />
      </svg>
    ),
  },
  {
    id: "vida",
    group: "AGENTE",
    label: "Vida",
    subtitle:
      "Organiza tu inbox de pendientes, objetivos persistentes, schedules automáticos, misiones y plan diario.",
    keywords: "vida pendientes inbox tareas objetivos metas schedules cron follow ups misiones plan diario rendimiento",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="5" />
        <circle cx="12" cy="12" r="1.5" />
      </svg>
    ),
  },
  {
    id: "proactividad",
    group: "AGENTE",
    label: "Proactividad",
    subtitle:
      "Controla el modo concentración, reglas de automatización, compromisos detectados y horarios de silencio para avisos.",
    keywords: "proactividad foco concentracion reglas automatizaciones oportunidades compromisos avisos notificaciones silencio reuniones",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
      </svg>
    ),
  },
  {
    id: "memoria",
    group: "AGENTE",
    label: "Memoria",
    subtitle:
      "Administra preferencias aprendidas, consolida señales con Dreaming y edita los archivos Markdown de memoria persistente.",
    keywords: "memoria dreaming consolidacion preferencias aprendizaje markdown agents user memory",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
        <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
      </svg>
    ),
  },
  {
    id: "contexto",
    group: "AGENTE",
    label: "Contexto",
    subtitle:
      "Conecta Google Calendar y Gmail, sincroniza servidores MCP de agy, vigila repositorios de GitHub y revisa las trazas.",
    keywords: "contexto conectores gmail calendar agenda briefing mcp agy github repositorios pr cli trazas ejecuciones",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <line x1="2" y1="12" x2="22" y2="12" />
        <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
      </svg>
    ),
  },
  {
    id: "conexion",
    group: "SISTEMA",
    label: "App móvil y conexión",
    subtitle:
      "Vincula la app Android mediante Tailscale y código QR o apunta este cliente a otro servidor daemon Bun.",
    keywords: "android apk tailscale qr vincular movil celular servidor daemon url token reconectar sistema",
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <rect x="6" y="2" width="12" height="20" rx="2.5" />
        <line x1="12" y1="18" x2="12.01" y2="18" />
      </svg>
    ),
  },
];

const GROUPS: Array<SectionMeta["group"]> = ["PREFERENCIAS", "AGENTE", "SISTEMA"];

export function SettingsModal(props: SettingsModalProps) {
  const {
    config,
    connected,
    isMobileViewport,
    models,
    runtime,
    remote,
    availableClis,
    missions,
    proactivity,
    preferences,
    watched,
    goals,
    tasks,
    schedules,
    memory,
    connectors,
    mcpServers,
    personalContext,
    traces,
    initialSection = "general",
    onClose,
    onUpdateConfig,
    onKillSwitch,
    onResumeRuntime,
    onRefreshModels,
    onRotateToken,
    onReconnect,
    onOpenMissions,
    onOpenPlanning,
    onAddWatched,
    onRemoveWatched,
    onScanNow,
    onAskRepo,
    onAskPrompt,
    onCreateGoal,
    onUpdateGoal,
    onDeleteGoal,
    onRunGoal,
    onCreateTask,
    onUpdateTask,
    onDeleteTask,
    onUpdateConnector,
    onSyncConnector,
    onSyncAllConnectors,
    onRunBriefingNow,
    onCreateMcpServer,
    onUpdateMcpServer,
    onDeleteMcpServer,
    onRefreshMcpServer,
    onSyncAgyMcpServers,
    onDiscoverMcpServers,
    onImportMcpServer,
    onCreateSchedule,
    onToggleSchedule,
    onDeleteSchedule,
    onRunSchedule,
    onSaveMemory,
    onRunDreaming,
  } = props;

  const [activeSection, setActiveSection] = useState<SettingsSectionId>(initialSection);
  const [mobileView, setMobileView] = useState<"menu" | "detail">(() =>
    isMobileViewport ? "menu" : "detail",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [refreshingCatalog, setRefreshingCatalog] = useState(false);

  const currentConn = getDaemonConnection();
  const [daemonUrl, setDaemonUrl] = useState(currentConn.baseUrl);
  const [daemonToken, setDaemonToken] = useState(currentConn.token);
  const [qrMode, setQrMode] = useState<"install" | "pair">("install");
  const [copiedMode, setCopiedMode] = useState<"link" | "json" | null>(null);

  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const sphereVisible = useSphereVisible();
  const onAndroid = isAndroidApp();

  const mainModelOpt = findModelOption(config.provider, config.model, models);
  const mainModelLabel = mainModelOpt?.label ?? config.model;
  const mainHasEffort = !mainModelOpt || mainModelOpt.supportedEfforts.length > 0;

  const lifeBadgeCount = useMemo(
    () =>
      tasks.filter((t) => t.status !== "done").length +
      goals.filter((g) => g.status === "active").length,
    [tasks, goals],
  );
  const hasSuggestedPrefs = useMemo(
    () => Boolean(preferences?.items.some((item) => item.status === "suggested")),
    [preferences],
  );
  const activeFinish =
    FINISH_OPTIONS.find((f) => f.id === config.finish) ?? FINISH_OPTIONS[0];

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredSections = useMemo(() => {
    if (!normalizedQuery) return SECTIONS;
    return SECTIONS.filter(
      (s) =>
        s.label.toLowerCase().includes(normalizedQuery) ||
        s.subtitle.toLowerCase().includes(normalizedQuery) ||
        s.group.toLowerCase().includes(normalizedQuery) ||
        s.keywords.includes(normalizedQuery),
    );
  }, [normalizedQuery]);

  // If filtering on desktop hides the active section, auto-select the first match
  useEffect(() => {
    if (!isMobileViewport && filteredSections.length > 0) {
      if (!filteredSections.some((s) => s.id === activeSection)) {
        setActiveSection(filteredSections[0].id);
      }
    }
  }, [filteredSections, activeSection, isMobileViewport]);

  // Scroll right pane to top on section switch
  useEffect(() => {
    if (contentScrollRef.current) {
      contentScrollRef.current.scrollTop = 0;
    }
  }, [activeSection, mobileView]);

  // Keyboard Escape handling — respects any open native <dialog> (Missions/Planning/Preferences)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector("dialog[open]")) return;
      if (isMobileViewport && mobileView === "detail") {
        setMobileView("menu");
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isMobileViewport, mobileView, onClose]);

  const activeMeta =
    SECTIONS.find((s) => s.id === activeSection) ?? SECTIONS[0];

  const pairingPayload = JSON.stringify({
    url: remote.tailscaleUrl ?? remote.localUrl,
    wsUrl: remote.wsUrl ?? remote.localUrl.replace(/^http/, "ws") + "/ws",
    token: remote.token,
  });

  const qrValue =
    qrMode === "install"
      ? remote.mobileInstallUrl ?? ""
      : remote.pairDeepLink ?? "";

  const apkSizeMb =
    remote.apkSizeBytes !== null
      ? `${(remote.apkSizeBytes / (1024 * 1024)).toFixed(1)} MB`
      : null;

  const copyText = async (text: string, mode: "link" | "json") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(mode);
      setTimeout(() => setCopiedMode(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSelectSection = (id: SettingsSectionId) => {
    setActiveSection(id);
    if (isMobileViewport) {
      setMobileView("detail");
    }
  };

  const handleRefreshCatalog = async () => {
    if (refreshingCatalog) return;
    setRefreshingCatalog(true);
    try {
      await onRefreshModels();
    } finally {
      setRefreshingCatalog(false);
    }
  };

  const renderSectionBadge = (id: SettingsSectionId) => {
    if (id === "vida" && lifeBadgeCount > 0) {
      return <span className="st-nav-count mono">{lifeBadgeCount}</span>;
    }
    if (id === "proactividad" && proactivity?.focusReason) {
      return (
        <span
          className="st-nav-dot"
          style={{ background: "var(--sig-ok)" }}
          title={proactivity.focusReason}
        />
      );
    }
    if (id === "memoria" && (hasSuggestedPrefs || runtime.pendingMemorySignals > 0)) {
      return (
        <span
          className="st-nav-dot"
          style={{
            background:
              runtime.pendingMemorySignals > 0 ? "var(--sig-warn)" : "var(--sig-ok)",
          }}
          title={
            runtime.pendingMemorySignals > 0
              ? `${runtime.pendingMemorySignals} señales pendientes de Dreaming`
              : "Preferencias para revisar"
          }
        />
      );
    }
    if (id === "conexion" && config.tailscaleEnabled && remote.tailscaleUrl) {
      return (
        <span
          className="st-nav-dot"
          style={{ background: "var(--sig-ok)" }}
          title="Tailscale activo"
        />
      );
    }
    return null;
  };

  const renderSectionContent = () => {
    switch (activeSection) {
      case "general":
        return (
          <div className="st-stack">
            {/* Identidad */}
            <div className="st-block">
              <div className="st-block-head">
                <h3 className="st-block-title">Identidad</h3>
              </div>
              <div className="st-card-group">
                <div className="st-setting-row">
                  <div className="st-setting-info">
                    <label htmlFor="settings-bot-name" className="st-setting-label">
                      Nombre del agente orquestador
                    </label>
                    <div className="st-setting-desc">
                      Se muestra en la esfera, el encabezado del chat y las notificaciones.
                    </div>
                  </div>
                  <input
                    id="settings-bot-name"
                    type="text"
                    maxLength={18}
                    className="st-input st-input-inline"
                    value={config.name}
                    onChange={(e) => onUpdateConfig({ name: e.target.value })}
                  />
                </div>
              </div>
            </div>

            {/* Aspecto / Tema */}
            <div className="st-block">
              <div className="st-block-head">
                <h3 className="st-block-title">Tema de la interfaz</h3>
              </div>
              <div className="st-theme-grid">
                {THEME_OPTIONS.map((t) => {
                  const active = (config.theme ?? "dark") === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`st-option-card${active ? " is-selected" : ""}`}
                      aria-pressed={active}
                      onClick={() => onUpdateConfig({ theme: t.id })}
                    >
                      <span className="st-option-icon" aria-hidden>
                        {t.id === "dark" ? (
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                          </svg>
                        ) : t.id === "light" ? (
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="12" cy="12" r="4" />
                            <line x1="12" y1="2" x2="12" y2="4" />
                            <line x1="12" y1="20" x2="12" y2="22" />
                            <line x1="4.93" y1="4.93" x2="6.34" y2="6.34" />
                            <line x1="17.66" y1="17.66" x2="19.07" y2="19.07" />
                            <line x1="2" y1="12" x2="4" y2="12" />
                            <line x1="20" y1="12" x2="22" y2="12" />
                            <line x1="4.93" y1="19.07" x2="6.34" y2="17.66" />
                            <line x1="17.66" y1="6.34" x2="19.07" y2="4.93" />
                          </svg>
                        ) : (
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="2" y="3" width="20" height="14" rx="2" />
                            <line x1="8" y1="21" x2="16" y2="21" />
                            <line x1="12" y1="17" x2="12" y2="21" />
                          </svg>
                        )}
                      </span>
                      <span className="st-option-title">{t.label}</span>
                      <span className="st-option-desc">{t.desc}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Acabado de la esfera */}
            <div className="st-block">
              <div className="st-block-head">
                <h3 className="st-block-title">Acabado de la esfera</h3>
              </div>
              <div className="st-finish-grid">
                {FINISH_OPTIONS.map((f) => {
                  const active = config.finish === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      className={`st-option-card st-finish-card${active ? " is-selected" : ""}`}
                      aria-pressed={active}
                      onClick={() => onUpdateConfig({ finish: f.id })}
                    >
                      <span
                        className="st-sphere-swatch"
                        style={{ background: f.gradient }}
                        aria-hidden
                      />
                      <span className="st-option-title">{f.label}</span>
                      <span className="st-option-desc">{f.desc}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Aplicación */}
            <div className="st-block">
              <div className="st-block-head">
                <h3 className="st-block-title">Aplicación</h3>
              </div>
              <div className="st-card-group">
                {isTauriEnv() && (
                  <div className="st-setting-row">
                    <div className="st-setting-info">
                      <div className="st-setting-label">Mini esfera flotante</div>
                      <div className="st-setting-desc">
                        Siempre visible sobre otras ventanas. Arrastrá la barra para moverla o soltá archivos sobre ella.
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={sphereVisible}
                      aria-label="Mostrar u ocultar mini esfera flotante"
                      className={`st-switch${sphereVisible ? " is-on" : ""}`}
                      onClick={() => void setSphereVisible(!sphereVisible)}
                    >
                      <span className="st-switch-thumb" />
                    </button>
                  </div>
                )}

                <div className="st-setting-row">
                  <div className="st-setting-info">
                    <div className="st-setting-label">Pausar automatización (kill switch)</div>
                    <div className="st-setting-desc">
                      {config.paused
                        ? "El monitoreo, objetivos y schedules están pausados."
                        : "Detiene corridas activas y pausa monitoreo, objetivos y schedules hasta reanudar."}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.paused}
                    aria-label={config.paused ? "Reanudar automatización" : "Pausar automatización"}
                    className={`st-switch${config.paused ? " is-on is-warn" : ""}`}
                    onClick={() => {
                      if (config.paused) {
                        onResumeRuntime();
                      } else {
                        onKillSwitch();
                      }
                    }}
                  >
                    <span className="st-switch-thumb" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        );

      case "modelos":
        return (
          <div className="st-stack">
            {/* Agente principal */}
            <div className="st-block">
              <div className="st-block-head">
                <h3 className="st-block-title">Agente principal</h3>
                <button
                  type="button"
                  className="btn-ghost mono st-mini-btn"
                  disabled={refreshingCatalog}
                  onClick={() => void handleRefreshCatalog()}
                >
                  {refreshingCatalog ? "Actualizando…" : "Actualizar catálogo"}
                </button>
              </div>
              <div className="st-card-group st-overflow-visible">
                <div className="st-setting-row">
                  <div className="st-setting-info">
                    <div className="st-setting-label">Modelo y esfuerzo del orquestador</div>
                    <div className="st-setting-desc">
                      Modelo usado en la conversación principal con {config.name}.
                    </div>
                  </div>
                  <div className="st-picker-pill">
                    <PickerStrip
                      provider={config.provider}
                      model={config.model}
                      effort={config.effort}
                      catalogs={models}
                      placement="down"
                      onRefreshModels={onRefreshModels}
                      onChange={(next: {
                        provider: ProviderId;
                        model: string;
                        effort: EffortLevel;
                      }) => onUpdateConfig(next)}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Hilos de trabajo */}
            <div className="st-block">
              <div className="st-block-head">
                <h3 className="st-block-title">Hilos de trabajo</h3>
              </div>
              <div className="st-card-group st-overflow-visible">
                <div className="st-setting-row">
                  <div className="st-setting-info">
                    <div className="st-setting-label">Modelo y esfuerzo para hilos</div>
                    <div className="st-setting-desc">
                      Por defecto los hilos heredan la configuración del agente principal.
                    </div>
                  </div>
                  <div className="st-segmented" role="group" aria-label="Modo de modelo para hilos">
                    <button
                      type="button"
                      className={`st-seg-btn${config.threadUseMainModel ? " is-active" : ""}`}
                      onClick={() => onUpdateConfig({ threadUseMainModel: true })}
                    >
                      Igual al principal
                    </button>
                    <button
                      type="button"
                      className={`st-seg-btn${!config.threadUseMainModel ? " is-active" : ""}`}
                      onClick={() => {
                        if (config.threadUseMainModel) {
                          onUpdateConfig({
                            threadUseMainModel: false,
                            threadProvider: config.provider,
                            threadModel: config.model,
                            threadEffort: config.effort,
                          });
                        }
                      }}
                    >
                      Personalizado
                    </button>
                  </div>
                </div>

                {config.threadUseMainModel ? (
                  <div className="st-setting-row">
                    <div className="st-setting-info">
                      <div className="st-setting-label">Configuración heredada</div>
                      <div className="st-setting-desc">
                        Se actualiza automáticamente si cambiás el modelo principal.
                      </div>
                    </div>
                    <span className="mono st-value-chip">
                      {config.provider} / {mainModelLabel}
                      {mainHasEffort ? ` · ${effortLabel(config.effort)}` : ""}
                    </span>
                  </div>
                ) : (
                  <div className="st-setting-row">
                    <div className="st-setting-info">
                      <div className="st-setting-label">Modelo para hilos nuevos</div>
                      <div className="st-setting-desc">
                        Se aplica al abrir nuevos hilos desde el panel derecho o el orquestador.
                      </div>
                    </div>
                    <div className="st-picker-pill">
                      <PickerStrip
                        provider={config.threadProvider}
                        model={config.threadModel}
                        effort={config.threadEffort}
                        catalogs={models}
                        placement="down"
                        onRefreshModels={onRefreshModels}
                        onChange={(next) =>
                          onUpdateConfig({
                            threadProvider: next.provider,
                            threadModel: next.model,
                            threadEffort: next.effort,
                          })
                        }
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Gobernanza y límites */}
            <div className="st-block">
              <div className="st-block-head">
                <h3 className="st-block-title">Gobernanza y límites</h3>
              </div>
              <div className="st-card-group">
                <div className="st-setting-row">
                  <div className="st-setting-info">
                    <label htmlFor="settings-max-threads" className="st-setting-label">
                      Máx. hilos simultáneos
                    </label>
                    <div className="st-setting-desc">
                      Cantidad máxima de agentes ejecutando tareas en paralelo (1 a 12).
                    </div>
                  </div>
                  <input
                    id="settings-max-threads"
                    type="number"
                    min={1}
                    max={12}
                    className="st-input st-input-number mono"
                    value={config.maxConcurrentThreads}
                    onChange={(e) =>
                      onUpdateConfig({
                        maxConcurrentThreads: Math.max(
                          1,
                          Math.min(12, Number(e.target.value) || 1),
                        ),
                      })
                    }
                  />
                </div>

                <div className="st-setting-row">
                  <div className="st-setting-info">
                    <label htmlFor="settings-daily-budget" className="st-setting-label">
                      Límite diario USD{" "}
                      <span className="mono st-inline-muted">
                        (hoy ${runtime.todayCostUsd.toFixed(2)})
                      </span>
                    </label>
                    <div className="st-setting-desc">
                      Usa 0 para trabajar sin límite de gasto diario automático.
                    </div>
                  </div>
                  <input
                    id="settings-daily-budget"
                    type="number"
                    min={0}
                    step={0.5}
                    className="st-input st-input-number mono"
                    value={config.dailyBudgetUsd}
                    onChange={(e) =>
                      onUpdateConfig({
                        dailyBudgetUsd: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    placeholder="0"
                  />
                </div>
              </div>
            </div>
          </div>
        );

      case "vida":
        return (
          <LifeSettingsSection
            missions={missions}
            goals={goals}
            tasks={tasks}
            schedules={schedules}
            preferences={preferences}
            onOpenMissions={onOpenMissions}
            onOpenPlanning={onOpenPlanning}
            onCreateGoal={onCreateGoal}
            onUpdateGoal={onUpdateGoal}
            onDeleteGoal={onDeleteGoal}
            onRunGoal={onRunGoal}
            onCreateTask={onCreateTask}
            onUpdateTask={onUpdateTask}
            onDeleteTask={onDeleteTask}
            onCreateSchedule={onCreateSchedule}
            onToggleSchedule={onToggleSchedule}
            onDeleteSchedule={onDeleteSchedule}
            onRunSchedule={onRunSchedule}
          />
        );

      case "proactividad":
        return proactivity ? (
          <Suspense
            fallback={<div className="st-empty-row">Cargando proactividad…</div>}
          >
            <ProactivityPane state={proactivity} watched={watched} />
          </Suspense>
        ) : (
          <div className="st-card-group">
            <div className="st-empty-row">
              Esperando sincronización del estado de proactividad con el daemon…
            </div>
          </div>
        );

      case "memoria":
        return (
          <MemorySettingsSection
            memory={memory}
            preferences={preferences}
            runtime={runtime}
            onSaveMemory={onSaveMemory}
            onRunDreaming={onRunDreaming}
          />
        );

      case "contexto":
        return (
          <ContextSettingsSection
            connectors={connectors}
            personalContext={personalContext}
            mcpServers={mcpServers}
            watched={watched}
            availableClis={availableClis}
            models={models}
            traces={traces}
            runtime={runtime}
            remote={remote}
            onUpdateConnector={onUpdateConnector}
            onSyncConnector={onSyncConnector}
            onSyncAllConnectors={onSyncAllConnectors}
            onRunBriefingNow={onRunBriefingNow}
            onCreateMcpServer={onCreateMcpServer}
            onUpdateMcpServer={onUpdateMcpServer}
            onDeleteMcpServer={onDeleteMcpServer}
            onRefreshMcpServer={onRefreshMcpServer}
            onSyncAgyMcpServers={onSyncAgyMcpServers}
            onDiscoverMcpServers={onDiscoverMcpServers}
            onImportMcpServer={onImportMcpServer}
            onAddWatched={onAddWatched}
            onRemoveWatched={onRemoveWatched}
            onScanNow={onScanNow}
            onAskRepo={onAskRepo}
            onAskPrompt={onAskPrompt}
            onRefreshModels={onRefreshModels}
            onCloseModal={onClose}
          />
        );

      case "conexion":
        return (
          <div className="st-stack">
            {/* Android App (.apk) + Tailscale QR */}
            <div className="st-block">
              <div className="st-block-head">
                <h3 className="st-block-title">App Android (.apk) · Tailscale</h3>
              </div>
              <div className="st-card-group">
                <div className="st-setting-row">
                  <div className="st-setting-info">
                    <div className="st-setting-label">Acceso remoto por Tailscale</div>
                    <div className="st-setting-desc">
                      Genera el código QR para instalar el APK y vincular tu celular por Tailnet.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.tailscaleEnabled}
                    aria-label="Activar o desactivar acceso por Tailscale"
                    className={`st-switch${config.tailscaleEnabled ? " is-on" : ""}`}
                    onClick={() =>
                      onUpdateConfig({ tailscaleEnabled: !config.tailscaleEnabled })
                    }
                  >
                    <span className="st-switch-thumb" />
                  </button>
                </div>

                {config.tailscaleEnabled ? (
                  <div className="st-qr-panel">
                    {qrValue ? (
                      <>
                        <div className="st-qr-topbar">
                          <div className="st-segmented">
                            <button
                              type="button"
                              className={`st-seg-btn${qrMode === "install" ? " is-active" : ""}`}
                              onClick={() => setQrMode("install")}
                            >
                              Instalar app
                            </button>
                            <button
                              type="button"
                              className={`st-seg-btn${qrMode === "pair" ? " is-active" : ""}`}
                              onClick={() => setQrMode("pair")}
                            >
                              Re-vincular
                            </button>
                          </div>
                          <span
                            className="mono"
                            style={{
                              fontSize: 11.5,
                              color: remote.apkAvailable
                                ? "var(--sig-ok)"
                                : "var(--sig-warn)",
                            }}
                          >
                            {remote.apkAvailable
                              ? `APK listo${apkSizeMb ? ` · ${apkSizeMb}` : ""}`
                              : "APK sin compilar"}
                          </span>
                        </div>

                        <div className="st-qr-body">
                          <QrCodeSvg
                            value={qrValue}
                            size={156}
                            alt={
                              qrMode === "install"
                                ? "QR para instalar y vincular app Android"
                                : "QR de emparejamiento rápido"
                            }
                          />
                          <div className="st-qr-info">
                            <div className="st-qr-steps">
                              {qrMode === "install"
                                ? "1. Escanea con la cámara de Android.\n2. Descarga e instala el APK.\n3. Ábrela: ya entra conectada directo."
                                : "Solo si ya instalaste el APK y rotaste el token o cambiaste de IP."}
                            </div>
                            <div className="mono st-qr-url">{remote.tailscaleUrl}</div>
                            {!remote.apkAvailable && (
                              <div className="mono" style={{ fontSize: 11.5, color: "var(--sig-warn)" }}>
                                Corre: bun run build:android
                              </div>
                            )}
                          </div>
                        </div>
                      </>
                    ) : (
                      <div className="mono st-setting-desc">
                        Instala o activa Tailscale en Windows (IP 100.x) para generar el QR.
                      </div>
                    )}

                    <div className="st-row-actions">
                      {remote.mobileInstallUrl && (
                        <button
                          type="button"
                          className="btn-outline st-mini-btn"
                          onClick={() =>
                            void copyText(remote.mobileInstallUrl!, "link")
                          }
                        >
                          {copiedMode === "link" ? "Enlace copiado ✓" : "Copiar enlace QR"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-outline st-mini-btn"
                        onClick={() => void copyText(pairingPayload, "json")}
                      >
                        {copiedMode === "json" ? "JSON copiado ✓" : "Copiar JSON"}
                      </button>
                      <button
                        type="button"
                        className="btn-ghost st-mini-btn"
                        onClick={onRotateToken}
                      >
                        Rotar token
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="st-empty-row">
                    Activa Tailscale arriba para mostrar el código QR de instalación y vinculación en Android.
                  </div>
                )}

                {onAndroid && (
                  <div className="st-setting-row">
                    <div className="st-setting-info">
                      <div className="st-setting-label">Vinculación en este dispositivo</div>
                      <div className="st-setting-desc">
                        Abre la pantalla nativa de emparejamiento de Android para cambiar de PC o token.
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-outline st-action-btn"
                      onClick={() => openAndroidPairingScreen()}
                    >
                      Cambiar servidor
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Daemon endpoint override */}
            <div className="st-block">
              <div className="st-block-head">
                <h3 className="st-block-title">Conexión al daemon Bun</h3>
              </div>
              <div className="st-card-group">
                <div className="st-form-row">
                  <div className="st-setting-desc">
                    Dirección HTTP del daemon local o remoto al que se conecta esta interfaz.
                  </div>
                  <div className="st-form-controls">
                    <input
                      type="text"
                      className="st-input mono"
                      style={{ flex: 1, minWidth: 160 }}
                      value={daemonUrl}
                      onChange={(e) => setDaemonUrl(e.target.value)}
                      placeholder="http://127.0.0.1:3742"
                    />
                    <button
                      type="button"
                      className="btn-primary st-submit-btn"
                      onClick={() => {
                        setDaemonConnection(daemonUrl, daemonToken);
                        onReconnect();
                        onClose();
                      }}
                    >
                      Aplicar
                    </button>
                  </div>
                  {daemonUrl !== "http://127.0.0.1:3742" && (
                    <input
                      type="password"
                      className="st-input mono"
                      value={daemonToken}
                      onChange={(e) => setDaemonToken(e.target.value)}
                      placeholder="Token Bearer de Tailscale"
                    />
                  )}
                </div>

                <div className="st-setting-row">
                  <div className="st-setting-info">
                    <div className="st-setting-label">Estado del servidor</div>
                    <div className="st-setting-desc mono">
                      Local: {remote.localUrl}
                      {remote.tailscaleUrl ? ` · Tailnet: ${remote.tailscaleUrl}` : ""}
                    </div>
                  </div>
                  <span
                    className="st-status-pill mono"
                    style={{
                      color: connected ? "var(--sig-ok)" : "var(--sig-warn)",
                    }}
                  >
                    {connected ? "Conectado" : "Reconectando"}
                  </span>
                </div>
              </div>
            </div>
          </div>
        );
    }
  };

  const showSidebar = !isMobileViewport || mobileView === "menu";
  const showContent = !isMobileViewport || mobileView === "detail";

  return (
    <div
      className={`modal-backdrop st-backdrop${isMobileViewport ? " is-mobile" : ""}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Configuración"
        className={`st-modal${isMobileViewport ? " is-mobile" : ""}`}
      >
        {/* LEFT SIDEBAR (Desktop always visible; Mobile visible when mobileView === "menu") */}
        {showSidebar && (
          <aside className="st-sidebar" aria-label="Secciones de configuración">
            {isMobileViewport && (
              <div className="st-mobile-bar">
                <strong className="st-mobile-title">Configuración</strong>
                <button
                  type="button"
                  className="st-close-btn"
                  aria-label="Cerrar configuración"
                  onClick={onClose}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            )}

            <div className="st-search-wrap">
              <span className="st-search-icon" aria-hidden>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="11" cy="11" r="7" />
                  <line x1="20" y1="20" x2="16.65" y2="16.65" />
                </svg>
              </span>
              <input
                type="search"
                className="st-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar ajustes"
                aria-label="Buscar ajustes"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="st-search-clear"
                  aria-label="Limpiar búsqueda"
                  onClick={() => setSearchQuery("")}
                >
                  ✕
                </button>
              )}
            </div>

            <nav className="st-nav-scroll">
              {filteredSections.length === 0 ? (
                <div className="st-nav-empty">
                  Sin resultados para «{searchQuery.trim()}»
                </div>
              ) : (
                GROUPS.map((group) => {
                  const items = filteredSections.filter((s) => s.group === group);
                  if (items.length === 0) return null;
                  return (
                    <div key={group} className="st-nav-group">
                      <div className="st-nav-heading">{group}</div>
                      {items.map((item) => {
                        const isActive = !isMobileViewport && activeSection === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={`st-nav-item${isActive ? " is-active" : ""}`}
                            aria-current={isActive ? "page" : undefined}
                            onClick={() => handleSelectSection(item.id)}
                          >
                            <span className="st-nav-icon" aria-hidden>
                              {item.icon}
                            </span>
                            <span className="st-nav-text">
                              <span className="st-nav-label">{item.label}</span>
                              {isMobileViewport && (
                                <span className="st-nav-sub">{item.subtitle}</span>
                              )}
                            </span>
                            {renderSectionBadge(item.id)}
                            {isMobileViewport && (
                              <span className="st-nav-chevron" aria-hidden>
                                ›
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  );
                })
              )}
            </nav>

            <div className="st-sidebar-footer">
              <div className="st-profile-avatar">
                <span
                  className="st-profile-sphere"
                  style={{ background: activeFinish.gradient }}
                />
                <span
                  className="st-profile-dot"
                  style={{
                    background: connected ? "var(--sig-ok)" : "var(--sig-warn)",
                  }}
                />
              </div>
              <div className="st-profile-meta">
                <div className="st-profile-name">{config.name}</div>
                <div className="st-profile-sub mono">
                  {connected
                    ? `${config.provider} · ${mainModelLabel}`
                    : "Reconectando daemon…"}
                </div>
              </div>
            </div>
          </aside>
        )}

        {/* RIGHT CONTENT PANE (Desktop always visible; Mobile visible when mobileView === "detail") */}
        {showContent && (
          <section className="st-main" aria-label={activeMeta.label}>
            {isMobileViewport ? (
              <div className="st-mobile-bar">
                <button
                  type="button"
                  className="st-back-btn"
                  onClick={() => setMobileView("menu")}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="15 18 9 12 15 6" />
                  </svg>
                  <span>Ajustes</span>
                </button>
                <strong className="st-mobile-title">{activeMeta.label}</strong>
                <button
                  type="button"
                  className="st-close-btn"
                  aria-label="Cerrar configuración"
                  onClick={onClose}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="st-close-btn st-desktop-close"
                aria-label="Cerrar configuración"
                title="Cerrar (Esc)"
                onClick={onClose}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            )}

            <div ref={contentScrollRef} className="st-main-scroll">
              <div className="st-main-inner">
                <header className="st-section-header">
                  <h2 className="st-section-title">{activeMeta.label}</h2>
                  <p className="st-section-subtitle">{activeMeta.subtitle}</p>
                </header>

                {renderSectionContent()}
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
