import type { GitHubProfile, GitHubRepoSummary } from "@agente-proactivo/shared";
import { runCommand } from "../runner/spawn";

const EMPTY_PROFILE: GitHubProfile = {
  authenticated: false,
  login: null,
  name: null,
  repos: [],
  refreshedAt: null,
};

export interface GitHubIdentityOptions {
  demoMode?: boolean;
  ttlMs?: number;
  /** Optional override for deterministic tests without hitting live gh CLI */
  mockProfile?: GitHubProfile;
}

/**
 * Discovers the user's GitHub owner (`gh api user`) and repositories
 * (`gh repo list`) automatically so the orchestrator and harness never force
 * the user to manually type their owner or add every repo by hand.
 */
export class GitHubIdentityService {
  private profile: GitHubProfile = { ...EMPTY_PROFILE };
  private lastFetchAt = 0;
  private inflight: Promise<GitHubProfile> | null = null;
  private readonly ttlMs: number;
  private readonly demoMode: boolean;
  private readonly mockProfile?: GitHubProfile;

  constructor(options: GitHubIdentityOptions = {}) {
    this.demoMode = Boolean(options.demoMode);
    this.ttlMs = options.ttlMs ?? 5 * 60_000;
    this.mockProfile = options.mockProfile;
    if (this.mockProfile) {
      this.profile = { ...this.mockProfile };
      this.lastFetchAt = Date.now();
    }
  }

  getCachedProfile(): GitHubProfile {
    return this.profile;
  }

  async getProfile(opts: { refresh?: boolean } = {}): Promise<GitHubProfile> {
    if (this.mockProfile) {
      return this.profile;
    }

    const now = Date.now();
    if (!opts.refresh && this.lastFetchAt > 0 && now - this.lastFetchAt < this.ttlMs) {
      return this.profile;
    }

    if (this.inflight) {
      return this.inflight;
    }

    this.inflight = this.fetchLiveProfile().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  /**
   * Resolves `owner/repo`, `owner/repo#12`, or bare `repo` / `repo#12` using
   * the authenticated `gh` login and discovered repository list.
   */
  resolveRepoSpec(rawSpec: string): { repo: string | null; prNumber: number | null } {
    const cleaned = rawSpec.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "");
    if (!cleaned) return { repo: null, prNumber: null };

    const [repoPartRaw, prPart] = cleaned.split("#");
    const repoPart = repoPartRaw.trim().replace(/^\/+|\/+$/g, "");
    let prNumber: number | null = null;
    if (prPart) {
      const parsed = Number.parseInt(prPart.trim(), 10);
      if (!Number.isNaN(parsed) && parsed > 0) prNumber = parsed;
    }

    if (!repoPart) return { repo: null, prNumber };

    if (repoPart.includes("/")) {
      const parts = repoPart.split("/").filter(Boolean);
      if (parts.length >= 2) {
        return { repo: `${parts[0]}/${parts[1]}`, prNumber };
      }
      return { repo: null, prNumber };
    }

    const lower = repoPart.toLowerCase();
    const matched = this.profile.repos.find(
      (r) =>
        r.name.toLowerCase() === lower ||
        r.nameWithOwner.toLowerCase() === lower,
    );
    if (matched) {
      return { repo: matched.nameWithOwner, prNumber };
    }

    if (this.profile.login) {
      return { repo: `${this.profile.login}/${repoPart}`, prNumber };
    }

    return { repo: null, prNumber };
  }

  formatForPrompt(): string {
    const p = this.profile;
    if (!p.authenticated || !p.login) {
      return Bun.which("gh")
        ? "gh instalado (sin sesión autenticada o aún sin consultar)"
        : "gh no instalado";
    }
    const active = p.repos.filter((r) => !r.isArchived);
    const preview = active
      .slice(0, 18)
      .map((r) => `${r.nameWithOwner}${r.isPrivate ? " (priv)" : ""}`)
      .join(", ");
    const more =
      active.length > 18 ? ` (+${active.length - 18} más)` : "";
    return `usuario ${p.login}${p.name ? ` (${p.name})` : ""} · ${active.length} repos activos${preview ? `: ${preview}${more}` : ""}`;
  }

  private async fetchLiveProfile(): Promise<GitHubProfile> {
    if (this.demoMode || !Bun.which("gh")) {
      this.lastFetchAt = Date.now();
      return this.profile;
    }

    try {
      const [userRes, reposRes] = await Promise.all([
        runCommand(
          "gh",
          ["api", "user", "--jq", "{login:.login,name:.name}"],
          { timeoutMs: 10_000 },
        ),
        runCommand(
          "gh",
          [
            "repo",
            "list",
            "--limit",
            "100",
            "--json",
            "nameWithOwner,name,isPrivate,isArchived,pushedAt",
          ],
          { timeoutMs: 15_000 },
        ),
      ]);

      let login: string | null = null;
      let name: string | null = null;
      if (userRes.exitCode === 0 && userRes.stdout.trim()) {
        try {
          const parsed = JSON.parse(userRes.stdout.trim()) as {
            login?: string;
            name?: string | null;
          };
          if (typeof parsed.login === "string" && parsed.login.trim()) {
            login = parsed.login.trim();
          }
          if (typeof parsed.name === "string" && parsed.name.trim()) {
            name = parsed.name.trim();
          }
        } catch {
          // ignore malformed user JSON
        }
      }

      let repos: GitHubRepoSummary[] = [];
      if (reposRes.exitCode === 0 && reposRes.stdout.trim()) {
        try {
          const list = JSON.parse(reposRes.stdout.trim()) as Array<{
            nameWithOwner?: string;
            name?: string;
            isPrivate?: boolean;
            isArchived?: boolean;
            pushedAt?: string | null;
          }>;
          if (Array.isArray(list)) {
            repos = list
              .filter((r) => typeof r.nameWithOwner === "string" && r.nameWithOwner.includes("/"))
              .map((r) => ({
                nameWithOwner: r.nameWithOwner!,
                name: r.name || r.nameWithOwner!.split("/")[1] || r.nameWithOwner!,
                isPrivate: Boolean(r.isPrivate),
                isArchived: Boolean(r.isArchived),
                pushedAt: typeof r.pushedAt === "string" ? r.pushedAt : null,
              }));
            if (!login && repos.length > 0) {
              login = repos[0].nameWithOwner.split("/")[0] || null;
            }
          }
        } catch {
          // ignore malformed repo JSON
        }
      }

      this.profile = {
        authenticated: Boolean(login),
        login,
        name,
        repos,
        refreshedAt: new Date().toISOString(),
      };
      this.lastFetchAt = Date.now();
    } catch {
      this.lastFetchAt = Date.now();
    }

    return this.profile;
  }
}
