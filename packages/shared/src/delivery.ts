export interface VerificationCheck {
  command: string;
  exitCode: number;
  durationMs: number;
  output: string;
  timedOut: boolean;
}
export interface VerificationReport {
  current?: string;
  base?: string;
  startedAt: string;
  finishedAt?: string;
  checks: VerificationCheck[];
  tree?: string;
  snapshot?: string;
  summary?: string;
  diff?: string;
  target?: string;
}
export interface PullRequestDraft {
  updatePr?: number;
  repo: string;
  branch: string;
  target: string;
  title: string;
  body: string;
  commit: string;
  approvalId: string;
  pushed?: boolean;
  url?: string;
}
export interface CodeDelivery {
  status: "checking" | "failed" | "verified" | "preparing" | "pending" | "publishing" | "published";
  report: VerificationReport;
  previous?: { at: string; message: string }[];
  draft?: PullRequestDraft;
  message?: string;
}
export type DeliveryRequest =
  | { action: "verify" | "stop" | "repair" }
  | { action: "prepare"; target: string; title: string; body: string }
  | { action: "publish" | "reject"; approvalId: string; commit: string };
