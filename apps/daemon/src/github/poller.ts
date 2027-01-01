import type { WatchedTarget, WatchHealth, RuleDraft } from "@agente-proactivo/shared";
import { createHash } from "node:crypto";
import { cleanOutput } from "../runner/delivery";
import type { Store } from "../db";
import { runCommand } from "../runner/spawn";

export interface PrSnapshot {
  baseRefName?: string;
  sameRepository?: boolean;
  feedback?: ReviewNote[];
  reviewUnavailable?: boolean;
  number: number;
  title: string;
  state: string;
  headRefName: string;
  headSha: string;
  reviewDecision: string;
  mergeable: string;
  commentCount: number;
  failedChecks: string[];
  totalChecks: number;
  passingChecks: number;
}

type ReviewNote = { key: string; text: string; trusted: boolean; at: string };
type ReviewInput = {
  id?: string | number;
  body?: string;
  state?: string;
  path?: string;
  line?: number;
  authorAssociation?: string;
  author_association?: string;
  author?: { login?: string };
  user?: { login?: string };
  createdAt?: string;
  submittedAt?: string;
  updated_at?: string;
};

export function reviewNotes(items: ReviewInput[]): ReviewNote[] {
  return items
    .flatMap((item) => {
      const user = item.author?.login || item.user?.login || "";
      const body = item.body?.trim();
      if (
        !body ||
        /\[bot\]$/i.test(user) ||
        ["DISMISSED", "PENDING", "APPROVED"].includes(item.state ?? "")
      )
        return [];
      const location = item.path ? `${item.path}${item.line ? ":" + item.line : ""} · ` : "";
      return [
        {
          key: createHash("sha256")
            .update(JSON.stringify([item.id, user, location, body]))
            .digest("hex")
            .slice(0, 24),
          text: cleanOutput(`${user} · ${location}${body}`).slice(0, 850),
          trusted: ["OWNER", "MEMBER", "COLLABORATOR"].includes(
            item.authorAssociation ?? item.author_association ?? "",
          ),
          at: item.submittedAt || item.createdAt || item.updated_at || "",
        },
      ];
    })
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-60);
}

export type PrChangeKind =
  "ci_failed" | "changes_requested" | "new_comments" | "ready_to_merge" | "new_commit";

export interface DetectedPrChange {
  feedback?: ReviewNote[];
  kind: PrChangeKind;
  target: WatchedTarget;
  snapshot: PrSnapshot;
  summary: string;
  health: WatchHealth;
}

/**
 * Pure deterministic diff between previous and current PR snapshots.
 * Runs at zero AI cost before deciding whether to wake the orchestrator.
 */
export function detectPrChanges(
  target: WatchedTarget,
  prev: PrSnapshot | null,
  next: PrSnapshot,
): DetectedPrChange[] {
  const changes: DetectedPrChange[] = [];

  if (next.state !== "OPEN") {
    return changes;
  }
  if (prev && prev.number !== next.number) prev = null;
  const notes = next.feedback?.filter((n) => !prev?.feedback?.some((old) => old.key === n.key));

  const prevFailed = new Set(prev?.headSha === next.headSha ? prev.failedChecks : []);
  const newlyFailed = next.failedChecks.filter((c) => !prevFailed.has(c));

  if (newlyFailed.length > 0) {
    changes.push({
      kind: "ci_failed",
      target,
      snapshot: next,
      summary: `Falló ${newlyFailed.join(", ")} en PR #${next.number} (${target.repo}).`,
      health: "err",
    });
  }

  if (next.reviewDecision === "CHANGES_REQUESTED" && prev?.reviewDecision !== "CHANGES_REQUESTED") {
    changes.push({
      kind: "changes_requested",
      feedback: prev?.feedback ? notes : next.feedback?.slice(-5),
      target,
      snapshot: next,
      summary: `Se solicitaron cambios en PR #${next.number} (${target.repo}).`,
      health: "warn",
    });
  } else if (
    prev &&
    (prev.feedback && notes ? notes.length : next.commentCount > prev.commentCount)
  ) {
    const delta = notes?.length || next.commentCount - prev.commentCount;
    changes.push({
      kind: "new_comments",
      feedback: prev.feedback ? notes : undefined,
      target,
      snapshot: next,
      summary: `${delta === 1 ? "Entró 1 comentario nuevo" : `Entraron ${delta} comentarios nuevos`} en PR #${next.number} (${target.repo}).`,
      health: "warn",
    });
  }

  const allChecksGreen =
    next.totalChecks > 0 &&
    next.failedChecks.length === 0 &&
    next.passingChecks === next.totalChecks;
  const wasReady =
    prev !== null &&
    prev.reviewDecision === "APPROVED" &&
    prev.failedChecks.length === 0 &&
    prev.passingChecks === prev.totalChecks &&
    prev.totalChecks > 0;

  if (
    next.reviewDecision === "APPROVED" &&
    allChecksGreen &&
    next.mergeable !== "CONFLICTING" &&
    !wasReady
  ) {
    changes.push({
      kind: "ready_to_merge",
      target,
      snapshot: next,
      summary: `PR #${next.number} en ${target.repo} está aprobado con ${next.passingChecks}/${next.totalChecks} checks en verde.`,
      health: "ok",
    });
  }

  if (
    prev &&
    prev.headSha &&
    next.headSha &&
    prev.headSha !== next.headSha &&
    newlyFailed.length === 0
  ) {
    changes.push({
      kind: "new_commit",
      target,
      snapshot: next,
      summary: `Nuevo commit \`${next.headSha.slice(0, 7)}\` en PR #${next.number} (${target.repo}).`,
      health: next.failedChecks.length > 0 ? "err" : "ok",
    });
  }

  return changes;
}

export function deriveWatchHealth(snapshot: PrSnapshot): {
  status: WatchHealth;
  note: string;
} {
  if (snapshot.state !== "OPEN") {
    return { status: "ok", note: snapshot.state.toLowerCase() };
  }
  if (snapshot.failedChecks.length > 0) {
    return { status: "err", note: `falló ${snapshot.failedChecks[0]}` };
  }
  if (snapshot.reviewDecision === "CHANGES_REQUESTED") {
    return { status: "warn", note: "cambios pedidos" };
  }
  if (
    snapshot.reviewDecision === "APPROVED" &&
    snapshot.totalChecks > 0 &&
    snapshot.passingChecks === snapshot.totalChecks
  ) {
    return { status: "ok", note: "listo para merge" };
  }
  return {
    status: "ok",
    note: `${snapshot.passingChecks}/${snapshot.totalChecks} checks`,
  };
}

export class GitHubPoller {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private scanning = false;

  constructor(
    private readonly store: Store,
    private readonly onChange: (change: DetectedPrChange) => Promise<void> | void,
    private readonly onWatchedUpdated: () => void,
    private readonly run: typeof runCommand = runCommand,
  ) {}

  start(): void {
    if (this.timer) return;
    this.scheduleNext(4_000);
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleNext(delayMs?: number): void {
    const config = this.store.getConfig();
    const wait = delayMs ?? Math.max(30_000, config.pollIntervalMs);
    this.timer = setTimeout(async () => {
      try {
        if (!this.store.getConfig().paused) {
          await this.scanAll();
        }
      } catch (err) {
        console.error("[poller] scan error:", err);
      } finally {
        if (this.timer !== null) {
          this.scheduleNext();
        }
      }
    }, wait);
  }

  async scanAll(): Promise<{ scanned: number; changes: number; skippedGhMissing: boolean }> {
    if (this.scanning) {
      return { scanned: 0, changes: 0, skippedGhMissing: false };
    }
    if (this.run === runCommand && !Bun.which("gh")) {
      return { scanned: 0, changes: 0, skippedGhMissing: true };
    }

    this.scanning = true;
    let scanned = 0;
    let changeCount = 0;

    try {
      const targets = this.store.listWatched();
      const rules = (
        this.store.db.query("SELECT draft FROM automation_rules WHERE enabled=1").all() as {
          draft: string;
        }[]
      ).map((row) => JSON.parse(row.draft) as RuleDraft);
      for (const target of targets) {
        scanned++;
        const prNumber = target.prNumber ?? (await this.findLatestOpenPr(target.repo));
        if (!prNumber) {
          this.store.updateWatchedState(target.id, {
            status: "ok",
            note: "sin PRs abiertos",
          });
          continue;
        }

        // Fast ETag check against GitHub REST endpoint (304 consumes zero rate limit)
        const enabled = rules.filter(
          (r) => r.trigger.startsWith("github.") && (!r.mission || r.mission.watchId === target.id),
        );
        const follow = enabled.some(
          (r) =>
            r.trigger === "github.review_feedback" ||
            (r.trigger === "github.changes_requested" && r.mission),
        );
        // The PR ETag alone does not cover inline review comments or CI conclusions.
        const etagCheck = await this.checkEtag(target.repo, prNumber, target.etag);
        if (
          etagCheck.notModified &&
          !follow &&
          !enabled.some((r) => r.trigger === "github.ci_failed")
        ) {
          this.store.updateWatchedState(target.id, {
            lastCheckedAt: new Date().toISOString(),
          });
          continue;
        }

        const snapshot = await this.fetchPrSnapshot(target.repo, prNumber, follow);
        if (!snapshot) continue;

        const prev = this.store.getWatchedSnapshot(target.id) as PrSnapshot | null;
        if (snapshot.reviewUnavailable && prev?.number === snapshot.number) {
          snapshot.feedback = prev.feedback;
        }
        const changes = detectPrChanges(target, prev, snapshot);
        const health = deriveWatchHealth(snapshot);

        this.store.updateWatchedState(target.id, {
          status: health.status,
          note: health.note + (snapshot.reviewUnavailable ? " · Revisión de línea pendiente" : ""),
          lastSha: snapshot.headSha,
          etag: etagCheck.etag ?? target.etag,
          snapshot: snapshot as unknown as Record<string, unknown>,
        });

        for (const change of changes) {
          changeCount++;
          await this.onChange(change);
        }
      }

      if (scanned > 0) {
        this.onWatchedUpdated();
      }
    } finally {
      this.scanning = false;
    }

    return { scanned, changes: changeCount, skippedGhMissing: false };
  }

  private async checkEtag(
    repo: string,
    prNumber: number,
    prevEtag: string | null,
  ): Promise<{ notModified: boolean; etag: string | null }> {
    const args = ["api", `repos/${repo}/pulls/${prNumber}`, "-i"];
    if (prevEtag) {
      args.push("-H", `If-None-Match: ${prevEtag}`);
    }
    const res = await this.run("gh", args, { timeoutMs: 15_000 });
    const headerBlock = res.stdout.split(/\r?\n\r?\n/, 1)[0] ?? "";
    const is304 = /HTTP\/[\d.]+\s+304/i.test(headerBlock) || /304 Not Modified/i.test(res.stderr);
    const etagMatch = headerBlock.match(/^etag:\s*(.+)$/im);
    return {
      notModified: is304,
      etag: etagMatch ? etagMatch[1].trim() : prevEtag,
    };
  }

  private async findLatestOpenPr(repo: string): Promise<number | null> {
    const res = await this.run(
      "gh",
      ["pr", "list", "--repo", repo, "--state", "open", "--limit", "1", "--json", "number"],
      { timeoutMs: 15_000 },
    );
    if (res.exitCode !== 0) return null;
    try {
      const parsed = JSON.parse(res.stdout) as Array<{ number: number }>;
      return parsed[0]?.number ?? null;
    } catch {
      return null;
    }
  }

  private async fetchPrSnapshot(
    repo: string,
    prNumber: number,
    follow: boolean,
  ): Promise<PrSnapshot | null> {
    const res = await this.run(
      "gh",
      [
        "pr",
        "view",
        String(prNumber),
        "--repo",
        repo,
        "--json",
        "number,title,state,headRefName,baseRefName,headRefOid,isCrossRepository,mergeable,reviewDecision,comments,reviews,statusCheckRollup",
      ],
      { timeoutMs: 20_000 },
    );
    if (res.exitCode !== 0) return null;

    try {
      const data = JSON.parse(res.stdout) as {
        number: number;
        title: string;
        state: string;
        headRefName: string;
        headRefOid: string;
        mergeable: string;
        reviewDecision: string;
        comments?: ReviewInput[];
        reviews?: ReviewInput[];
        baseRefName: string;
        isCrossRepository: boolean;
        statusCheckRollup?: Array<{
          name?: string;
          context?: string;
          conclusion?: string;
          state?: string;
        }>;
      };

      const checks = Array.isArray(data.statusCheckRollup) ? data.statusCheckRollup : [];
      const failedChecks: string[] = [];
      let passingChecks = 0;

      for (const c of checks) {
        const name = c.name || c.context || "check";
        const outcome = String(c.conclusion || c.state || "").toUpperCase();
        if (["FAILURE", "TIMED_OUT", "CANCELLED", "ERROR"].includes(outcome)) {
          failedChecks.push(name);
        } else if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(outcome)) {
          passingChecks++;
        }
      }

      let feedback: ReviewNote[] | undefined;
      let reviewUnavailable = false;
      if (follow && data.state === "OPEN") {
        try {
          const inline = await this.run(
            "gh",
            [
              "api",
              `repos/${repo}/pulls/${prNumber}/comments?sort=updated&direction=desc&per_page=50`,
              "--jq",
              "[.[] | {id,body,path,line,user:{login:.user.login},author_association,updated_at}]",
            ],
            { timeoutMs: 15000, maxOutputBytes: 500000 },
          );
          if (inline.exitCode !== 0 || inline.timedOut)
            throw new Error("Comentarios no disponibles");
          const rows = JSON.parse(inline.stdout) as ReviewInput[];
          feedback = reviewNotes([...(data.comments ?? []), ...(data.reviews ?? []), ...rows]);
        } catch {
          // A temporary comments outage must not hide new CI failures.
          reviewUnavailable = true;
        }
      }
      return {
        number: data.number,
        baseRefName: data.baseRefName,
        sameRepository: data.isCrossRepository === false,
        reviewUnavailable,
        feedback,
        title: data.title,
        state: data.state,
        headRefName: data.headRefName,
        headSha: data.headRefOid,
        reviewDecision: data.reviewDecision || "",
        mergeable: data.mergeable || "UNKNOWN",
        commentCount: (data.comments?.length ?? 0) + (data.reviews?.length ?? 0),
        failedChecks,
        totalChecks: checks.length,
        passingChecks,
      };
    } catch {
      return null;
    }
  }
}
