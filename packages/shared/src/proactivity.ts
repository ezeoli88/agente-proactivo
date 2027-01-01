import type { AgentNotification, NotificationKind } from "./types";

export const TRIGGERS = {
  "gmail.received": "Llega un correo",
  "calendar.upcoming": "Se acerca una reunión",
  "calendar.ended": "Termina una reunión",
  "calendar.conflict": "Se superponen eventos",
  "github.ci_failed": "Falla el CI",
  "github.ready_to_merge": "PR listo para integrar",
  "github.changes_requested": "Piden cambios en un PR",
  "github.review_feedback": "Comentarios y revisiones de PR",
  "task.due": "Vence un pendiente",
  "commitment.due": "Vence un compromiso",
} as const;

export const RULE_ACTIONS = {
  notify: "Avisarme",
  task: "Agregar al Inbox",
  commitment: "Hacer seguimiento",
  mission: "Crear una misión",
} as const;

export type Trigger = keyof typeof TRIGGERS;
export interface RuleDraft {
  mission?: {
    criteria: string;
    autoStart: boolean;
    watchId?: string;
    repairLimit?: number;
  };
  exactMatch?: "sender" | "repo";
  name: string;
  trigger: Trigger;
  contains: string;
  action: keyof typeof RULE_ACTIONS;
  template: string;
  cooldownMinutes: number;
  delayHours: number;
}
export interface AutomationRule extends RuleDraft {
  id: string;
  enabled: boolean;
  lastRunAt: string | null;
}
export interface AutomationRun {
  ruleId: string;
  name: string;
  result: string;
  status: "ok" | "skipped" | "error";
  at: string;
}

export interface Commitment {
  id: string;
  kind: "promise" | "waiting" | "reply";
  title: string;
  origin: "chat" | "gmail" | "manual" | "rule";
  evidence: string;
  dueAt: string | null;
  status: "suggested" | "open" | "done";
  taskId: string | null;
  resolution: string | null;
}

export interface FocusSettings {
  until: string | null;
  quietHours: boolean;
  start: string;
  end: string;
  meetings: boolean;
  allowUrgent: boolean;
  adaptive: boolean;
  scanSent: boolean;
}

export type AlertAction = "approve" | "reject" | "snooze" | "done" | "add" | "ignore";
export type AlertTarget =
  { kind: "decision"; id: string } | { kind: "task"; id: string; dueAt: string | null };

export interface AlertInteraction {
  key: string;
  target?: AlertTarget;
  actions: AlertAction[];
  feedback?: "useful" | "later";
}

export interface Opportunity {
  id: string;
  title: string;
  reason: string;
  dates: string[];
  proposal:
    | { kind: "rule"; draft: RuleDraft }
    | { kind: "inbox"; title: string; cron: string; cadence: string };
}

export interface ProactivityState {
  opportunities: Opportunity[];
  rules: AutomationRule[];
  runs: AutomationRun[];
  commitments: Commitment[];
  settings: FocusSettings;
  focusReason: string | null;
  deferred: number;
  grouped: NotificationKind[];
  recent: AgentNotification[];
}
