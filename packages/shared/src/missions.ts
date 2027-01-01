import type { EffortLevel, ProviderId } from "./types";
import type { CodeDelivery } from "./delivery";
import type { RouteInfo } from "./planning";

export type MissionPhase = "plan" | "execute" | "review" | "validate";
export type MissionStatus =
  "draft" | "running" | "paused" | "blocked" | "done" | "cancelled" | "verification";
export type MissionAction = "start" | "pause" | "resume" | "cancel";
export interface MissionModel {
  provider: ProviderId;
  model: string;
  effort: EffortLevel;
}
export type MissionTeam = Record<Exclude<MissionPhase, "plan">, MissionModel>;
export interface StageInput {
  title: string;
  criteria: string;
  /** One-based references to earlier stages. */
  dependsOn?: number[];
}
export interface MissionStage extends StageInput {
  dependsOn: number[];
  done: boolean;
  repairs: number;
  correction?: string;
}
export interface MissionInput {
  adaptive?: boolean;
  title: string;
  objective: string;
  criteria: string;
  goalId?: string;
  watchId?: string;
  sourceThreadId?: string;
  stages?: StageInput[];
  team?: MissionTeam;
}
export interface MissionOptions {
  adaptive?: boolean;
  repairLimit?: number;
  autoVerify?: boolean;
  guidance?: string;
  stages?: StageInput[];
  team?: MissionTeam;
  watchId?: string | null;
}
export interface MissionRun {
  route?: RouteInfo;
  phase: MissionPhase;
  stage: number;
  threadId: string;
  startedAt: string;
  endedAt?: string;
  verdict?: "pass" | "changes" | "blocked" | "error" | "cancelled";
  summary?: string;
  evidence?: string;
}
export interface PullRequestSource {
  number: number;
  sha: string;
  branch: string;
  base: string;
}
export interface MissionOrigin {
  ruleId: string;
  ruleName: string;
  eventId: string;
  context: string;
  pr?: PullRequestSource;
  autoStarted?: boolean;
}
export interface RepairAttempt {
  resolved?: boolean;
  command: string;
  diagnosis: string;
  tree: string;
  automatic: boolean;
  at: string;
}
export interface VerifiedSolution {
  id: string;
  command: string;
  diagnosis: string;
  solution: string;
  verifiedAt: string;
}
export interface SequenceInput {
  title: string;
  objective: string;
  criteria: string;
  team?: MissionTeam;
  adaptive?: boolean;
  repairLimit?: number;
  goalId?: string;
  repositories: { watchId: string; assignment: string }[];
}
export interface MissionSequence {
  id: string;
  title: string;
  index: number;
  items: { id: string; repo: string; assignment: string }[];
  handoff?: { repo: string; tree: string; summary: string; files: string; checks: string[] }[];
}
export interface Mission {
  sequence?: MissionSequence;
  adaptive?: boolean;
  completedAt?: string;
  origin?: MissionOrigin;
  repairLimit?: number;
  repairHistory?: RepairAttempt[];
  appliedSolutions?: string[];
  autoVerify?: boolean;
  baseCommit?: string;
  delivery?: CodeDelivery;
  id: string;
  title: string;
  objective: string;
  criteria: string;
  goalId: string | null;
  watchId: string | null;
  repo: string | null;
  sourceThreadId: string | null;
  workspace: string | null;
  branch: string | null;
  status: MissionStatus;
  phase: MissionPhase;
  stage: number;
  team: MissionTeam;
  stages: MissionStage[];
  runs: MissionRun[];
  reason: string | null;
  guidance: string;
  simulated: boolean;
  createdAt: string;
  updatedAt: string;
}
export const PHASE_LABELS: Record<MissionPhase, string> = {
  plan: "Planificación",
  execute: "Ejecución",
  review: "Revisión",
  validate: "Validación",
};
export const MAX_REPAIRS = 2;
export const MAX_STAGES = 12;
