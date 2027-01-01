import { randomUUID } from "node:crypto";
import type { Mission, RepairAttempt, VerifiedSolution } from "@agente-proactivo/shared";
import type { Store } from "../db";
import { cleanOutput } from "../runner/delivery";

// Keep only a short diagnostic. Paths, tokens and volatile line numbers make poor lookup keys.
function excerpt(text: string) {
  return cleanOutput(text)
    .replace(/(?:[A-Za-z]:[\\/]|\/)(?:[^\s\\/]+[\\/])+([^\s\\/]+)/g, "$1")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[oculto]")
    .replace(/[\w.+-]+@[\w.-]+\.[\w]+/g, "[correo]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 430);
}

export function failureOf(m: Mission): Omit<RepairAttempt, "automatic" | "at"> | null {
  const report = m.delivery?.report;
  const check = report?.checks.at(-1);
  if (
    !report?.tree ||
    !check ||
    check.exitCode <= 0 ||
    check.exitCode >= 126 ||
    check.timedOut ||
    !/^(git diff --check|(?:npm|bun|pnpm) run (test|typecheck|build|build:web)|cargo (test|build)|go (test|build) \.\/\.\.\.|python -m pytest -q)$/.test(
      check.command,
    )
  )
    return null;
  const lines = check.output.split(/\r?\n/).filter(Boolean);
  const message = lines.find((s) => /error|assert|expected|fail|panic|error de|exception/i.test(s));
  const diagnosis = excerpt(
    message || lines.slice(-2).join(" ") || "Código de salida " + check.exitCode,
  );
  return { command: check.command, diagnosis, tree: report.tree };
}

const terms = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\d_.-]{4,}/gu) ?? []);
export class Solutions {
  constructor(private store: Store) {}

  list(repo: string): VerifiedSolution[] {
    return this.store.db
      .query(
        "SELECT id,command,diagnosis,solution,verified_at AS verifiedAt FROM verified_solutions WHERE repo=? ORDER BY verified_at DESC LIMIT 40",
      )
      .all(repo.toLowerCase()) as VerifiedSolution[];
  }

  forget(repo: string, id: string) {
    return (
      this.store.db
        .query("DELETE FROM verified_solutions WHERE repo=? AND id=?")
        .run(repo.toLowerCase(), id).changes > 0
    );
  }

  relevant(m: Mission) {
    if (!m.repo || !m.watchId || m.simulated || m.phase !== "execute") return [];
    const failure = m.repairHistory?.at(-1);
    const query = terms(
      [
        m.title,
        m.objective,
        m.stages[m.stage - 1]?.correction,
        m.origin?.context,
        failure?.diagnosis,
      ].join(" "),
    );
    return this.list(m.repo)
      .map((item) => {
        const exact = item.command === failure?.command && item.diagnosis === failure.diagnosis;
        const shared = [...terms(item.diagnosis)].filter((t) => query.has(t)).length;
        return { item, score: exact ? 1000 : shared };
      })
      .filter((r) => r.score >= 2)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((r) => r.item);
  }

  remember(m: Mission) {
    const report = m.delivery?.report;
    if (
      !m.repo ||
      !m.watchId ||
      m.simulated ||
      m.delivery?.status !== "verified" ||
      !report?.tree ||
      !m.repairHistory?.length
    )
      return;
    const fix = m.runs.filter((r) => r.phase === "execute" && r.verdict === "pass").at(-1);
    if (!fix?.summary || fix.startedAt < m.repairHistory.at(-1)!.at) return;
    const solution = excerpt(fix.summary + " · " + (fix.evidence ?? ""));
    const repo = m.repo.toLowerCase();
    for (const attempt of m.repairHistory) {
      if (
        attempt.resolved ||
        attempt.tree === report.tree ||
        !report.checks.some((c) => c.command === attempt.command && c.exitCode === 0 && !c.timedOut)
      )
        continue;
      this.store.db
        .query(
          `INSERT INTO verified_solutions
        (id,repo,mission_id,command,diagnosis,solution,verified_at) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(repo,command,diagnosis) DO UPDATE SET
          solution=excluded.solution, mission_id=excluded.mission_id, verified_at=excluded.verified_at`,
        )
        .run(
          randomUUID(),
          repo,
          m.id,
          attempt.command,
          attempt.diagnosis,
          solution,
          new Date().toISOString(),
        );
      attempt.resolved = true;
    }
    this.store.db
      .query(
        `DELETE FROM verified_solutions WHERE repo=? AND id NOT IN
      (SELECT id FROM verified_solutions WHERE repo=? ORDER BY verified_at DESC LIMIT 40)`,
      )
      .run(repo, repo);
  }
}
