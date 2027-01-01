export interface DaySettings {
  start: string;
  end: string;
  taskMinutes: number;
  goalMinutes: number;
  breakMinutes: number;
  durations: Record<string, number>;
}

export interface PlanBlock {
  id: string;
  title: string;
  kind: "meeting" | "task" | "goal";
  minutes: number;
  start?: string;
  end?: string;
  note: string;
}

export interface DayPlan {
  settings: DaySettings;
  date: string;
  zone: string;
  syncedAt: string | null;
  blocks: PlanBlock[];
  overflow: PlanBlock[];
  skipped: PlanBlock[];
  allDay: string[];
  freeMinutes: number;
  focusMinutes: number;
  meetingMinutes: number;
}

export interface ModelStats {
  provider: string;
  model: string;
  success: number;
  failed: number;
  stopped: number;
  priced: number;
  usd: number;
  ms: number;
  tokens: number;
}
export interface ActivityReport {
  days: number;
  from: string;
  until: string;
  zone: string;
  dailyLimit: number;
  todayCost: number;
  estimatedMinutes: number;
  models: ModelStats[];
  tasks: number;
  missions: number;
  verified: number;
  published: number;
  repairs: number;
  automations: number;
  daily: { date: string; success: number; failed: number; usd: number }[];
  settings: PerformanceSettings;
}
export interface PerformanceSettings {
  adaptive: boolean;
  savedMinutesPerMission: number;
}
export interface RouteInfo {
  complexity: "simple" | "media" | "alta";
  reason: string;
  model: string;
  effort: string;
}
