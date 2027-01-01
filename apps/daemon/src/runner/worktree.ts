import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "./spawn";

export interface WorktreeHandle {
  path: string;
  branch: string;
  created: boolean;
}

/**
 * Creates an isolated git worktree under worktreesRoot so background agent threads
 * never touch or check out branches in the user's active working tree.
 */
export async function createIsolatedWorktree(params: {
  repoLocalPath: string;
  worktreesRoot: string;
  threadId: string;
  ref?: string;
}): Promise<WorktreeHandle> {
  const safeId = params.threadId.replace(/[^a-zA-Z0-9_-]/g, "");
  const branch = `agente/${safeId}`;
  const targetDir = join(params.worktreesRoot, safeId);

  if (existsSync(targetDir)) {
    return { path: targetDir, branch, created: false };
  }

  mkdirSync(params.worktreesRoot, { recursive: true });
  const baseRef = params.ref || "HEAD";
  const res = await runCommand(
    "git",
    [
      ...(process.platform === "win32" ? ["-c", "core.longpaths=true"] : []),
      "worktree", "add", "-b", branch, targetDir, baseRef,
    ],
    { cwd: params.repoLocalPath, timeoutMs: 30_000 },
  );

  if (res.exitCode !== 0) {
    throw new Error(
      `No se pudo crear git worktree (${res.stderr.trim() || "exit " + res.exitCode})`,
    );
  }

  return { path: targetDir, branch, created: true };
}

export async function removeIsolatedWorktree(
  repoLocalPath: string,
  worktreePath: string,
): Promise<void> {
  await runCommand("git", ["worktree", "remove", "--force", worktreePath], {
    cwd: repoLocalPath,
    timeoutMs: 20_000,
  });
}
