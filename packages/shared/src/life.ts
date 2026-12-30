import type {
  ConnectorId,
  ConnectorTransport,
  LifeDomain,
  McpTransport,
  PersonalContextSnapshot,
  TaskPriority,
  TaskSource,
  TaskStatus,
} from "./types";

export const LIFE_DOMAINS: readonly LifeDomain[] = [
  "personal",
  "dev",
  "salud",
  "finanzas",
  "hogar",
  "aprendizaje",
] as const;

export const LIFE_DOMAIN_LABELS: Record<LifeDomain, string> = {
  personal: "Personal",
  dev: "Dev",
  salud: "Salud",
  finanzas: "Finanzas",
  hogar: "Hogar",
  aprendizaje: "Aprendizaje",
};

export function isLifeDomain(value: string): value is LifeDomain {
  return (LIFE_DOMAINS as readonly string[]).includes(value);
}

export function lifeDomainLabel(domain: LifeDomain): string {
  return LIFE_DOMAIN_LABELS[domain] ?? domain;
}

export function isTaskPriority(value: string): value is TaskPriority {
  return value === "low" || value === "normal" || value === "high";
}

export function isTaskStatus(value: string): value is TaskStatus {
  return value === "open" || value === "done" || value === "snoozed";
}

export function isTaskSource(value: string): value is TaskSource {
  return (
    value === "user" ||
    value === "agent" ||
    value === "gmail" ||
    value === "calendar"
  );
}

export function isConnectorId(value: string): value is ConnectorId {
  return value === "gcalendar" || value === "gmail";
}

export function isConnectorTransport(value: string): value is ConnectorTransport {
  return (
    value === "claude_mcp" ||
    value === "agy_plugin" ||
    value === "ics" ||
    value === "mcp"
  );
}

export function isMcpTransport(value: string): value is McpTransport {
  return value === "http" || value === "stdio";
}

export function createEmptyPersonalContext(): PersonalContextSnapshot {
  return {
    calendar: {
      events: [],
      conflicts: [],
      syncedAt: null,
    },
    gmail: {
      messages: [],
      unreadCount: 0,
      syncedAt: null,
    },
  };
}
