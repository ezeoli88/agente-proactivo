import type { WatchedTarget, WatchHealth } from "@agente-proactivo/shared";
import type { Store } from "../db";
import { runCommand } from "../runner/spawn";

export interface PrSnapshot {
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

export type PrChangeKind =
  | "ci_failed"
  | "changes_requested"
  | "new_comments"
  | "ready_to_merge"
  | "new_commit";

export interface DetectedPrChange {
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

  const prevFailed = new Set(prev?.failedChecks ?? []);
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

  if (
    next.reviewDecision === "CHANGES_REQUESTED" &&
    prev?.reviewDecision !== "CHANGES_REQUESTED"
  ) {
    changes.push({
      kind: "changes_requested",
      target,
      snapshot: next,
      summary: `Se solicitaron cambios en PR #${next.number} (${target.repo}).`,
      health: "warn",
    });
  } else if (prev && next.commentCount > prev.commentCount) {
    const delta = next.commentCount - prev.commentCount;
    changes.push({
      kind: "new_comments",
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

  if (prev && prev.headSha && next.headSha && prev.headSha !== next.headSha && newlyFailed.length === 0) {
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
    if (!Bun.which("gh")) {
      return { scanned: 0, changes: 0, skippedGhMissing: true };
    }

    this.scanning = true;
    let scanned = 0;
    let changeCount = 0;

    try {
      const targets = this.store.listWatched();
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
        const etagCheck = await this.checkEtag(target.repo, prNumber, target.etag);
        if (etagCheck.notModified) {
          this.store.updateWatchedState(target.id, {
            lastCheckedAt: new Date().toISOString(),
          });
          continue;
        }

        const snapshot = await this.fetchPrSnapshot(target.repo, prNumber);
        if (!snapshot) continue;

        const prev = this.store.getWatchedSnapshot(target.id) as PrSnapshot | null;
        const changes = detectPrChanges(target, prev, snapshot);
        const health = deriveWatchHealth(snapshot);

        this.store.updateWatchedState(target.id, {
          status: health.status,
          note: health.note,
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
    const res = await runCommand("gh", args, { timeoutMs: 15_000 });
    const headerBlock = res.stdout.split(/\r?\n\r?\n/, 1)[0] ?? "";
    const is304 = /HTTP\/[\d.]+\s+304/i.test(headerBlock) || /304 Not Modified/i.test(res.stderr);
    const etagMatch = headerBlock.match(/^etag:\s*(.+)$/im);
    return {
      notModified: is304,
      etag: etagMatch ? etagMatch[1].trim() : prevEtag,
    };
  }

  private async findLatestOpenPr(repo: string): Promise<number | null> {
    const res = await runCommand(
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
  ): Promise<PrSnapshot | null> {
    const res = await runCommand(
      "gh",
      [
        "pr",
        "view",
        String(prNumber),
        "--repo",
        repo,
        "--json",
        "number,title,state,headRefName,headRefOid,mergeable,reviewDecision,comments,reviews,statusCheckRollup",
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
        comments?: unknown[];
        reviews?: unknown[];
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

      return {
        number: data.number,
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
