import { existsSync, mkdirSync, statSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { BotConfig, RemoteAccessInfo } from "@agente-proactivo/shared";

export interface DaemonRuntimeConfig {
  port: number;
  dbPath: string;
  demoMode: boolean;
  worktreesRoot: string;
  orchestratorDir: string;
  memoryDir: string;
  apkPath: string;
}

export function resolveDefaultApkPath(): string {
  if (process.env.AGENTE_APK_PATH) {
    return process.env.AGENTE_APK_PATH;
  }
  const distApk = resolve(
    import.meta.dir,
    "../../android/dist/agente-proactivo.apk",
  );
  if (existsSync(distApk)) return distApk;
  const releaseApk = resolve(
    import.meta.dir,
    "../../android/app/build/outputs/apk/release/app-release.apk",
  );
  if (existsSync(releaseApk)) return releaseApk;
  const gradleApk = resolve(
    import.meta.dir,
    "../../android/app/build/outputs/apk/debug/app-debug.apk",
  );
  if (existsSync(gradleApk)) return gradleApk;
  return distApk;
}

export function loadRuntimeConfig(): DaemonRuntimeConfig {
  const dataDir =
    process.env.AGENTE_DATA_DIR || join(homedir(), ".agente-proactivo");
  const dbPath = process.env.AGENTE_DB_PATH || join(dataDir, "state.db");
  const worktreesRoot = join(dataDir, "worktrees");
  const orchestratorDir = join(dataDir, "orchestrator");
  const memoryDir = join(dataDir, "memory");
  const apkPath = resolveDefaultApkPath();

  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  mkdirSync(worktreesRoot, { recursive: true });
  mkdirSync(orchestratorDir, { recursive: true });
  mkdirSync(memoryDir, { recursive: true });

  return {
    port: Number(process.env.AGENTE_PORT || 3742),
    dbPath,
    demoMode: process.env.AGENTE_DEMO_MODE === "1",
    worktreesRoot,
    orchestratorDir,
    memoryDir,
    apkPath,
  };
}

/**
 * Checks whether an IPv4 address belongs to Tailscale's CGNAT range (100.64.0.0/10).
 */
export function isTailscaleIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

let cachedTailscaleIp: { value: string | null; expiresAt: number } | null = null;
let cachedClis: { value: Record<string, boolean>; expiresAt: number } | null = null;

export function detectTailscaleIp(): string | null {
  if (process.env.AGENTE_TAILSCALE_IP) {
    return process.env.AGENTE_TAILSCALE_IP;
  }
  const now = Date.now();
  if (cachedTailscaleIp && now < cachedTailscaleIp.expiresAt) {
    return cachedTailscaleIp.value;
  }
  let found: string | null = null;
  const nets = networkInterfaces();
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal && isTailscaleIpv4(entry.address)) {
        found = entry.address;
        break;
      }
    }
    if (found) break;
  }
  cachedTailscaleIp = { value: found, expiresAt: now + 15_000 };
  return found;
}

export function buildRemoteAccessInfo(
  config: BotConfig,
  port: number,
  apkPath?: string,
): RemoteAccessInfo {
  const localUrl = `http://127.0.0.1:${port}`;
  const tailscaleIp = detectTailscaleIp();
  const tailscaleUrl = tailscaleIp ? `http://${tailscaleIp}:${port}` : null;
  const wsUrl = tailscaleIp ? `ws://${tailscaleIp}:${port}/ws` : null;

  const encodedToken = encodeURIComponent(config.remoteToken);
  const mobileInstallUrl = tailscaleUrl
    ? `${tailscaleUrl}/mobile?token=${encodedToken}`
    : null;
  const pairDeepLink = tailscaleUrl
    ? `agenteproactivo://pair?url=${encodeURIComponent(tailscaleUrl)}&token=${encodedToken}`
    : null;

  const resolvedApk = apkPath ?? resolveDefaultApkPath();
  let apkAvailable = false;
  let apkSizeBytes: number | null = null;
  let apkUpdatedAt: string | null = null;
  try {
    if (resolvedApk && existsSync(resolvedApk)) {
      const st = statSync(resolvedApk);
      if (st.isFile() && st.size > 0) {
        apkAvailable = true;
        apkSizeBytes = st.size;
        apkUpdatedAt = st.mtime.toISOString();
      }
    }
  } catch {
    // ignore stat errors
  }

  return {
    enabled: config.tailscaleEnabled,
    localUrl,
    tailscaleIp,
    tailscaleUrl,
    wsUrl,
    token: config.remoteToken,
    mobileInstallUrl,
    pairDeepLink,
    apkAvailable,
    apkSizeBytes,
    apkUpdatedAt,
  };
}

export function detectAvailableClis(): Record<string, boolean> {
  const now = Date.now();
  if (cachedClis && now < cachedClis.expiresAt) {
    return { ...cachedClis.value };
  }
  const bins = ["gh", "git", "claude", "codex", "agy", "opencode"];
  const result: Record<string, boolean> = {};
  for (const bin of bins) {
    result[bin] = Boolean(Bun.which(bin));
  }
  cachedClis = { value: result, expiresAt: now + 60_000 };
  return { ...result };
}
