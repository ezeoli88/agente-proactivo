import { mkdirSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import type { BotConfig, RemoteAccessInfo } from "@agente-proactivo/shared";

export interface DaemonRuntimeConfig {
  port: number;
  dbPath: string;
  demoMode: boolean;
  worktreesRoot: string;
}

export function loadRuntimeConfig(): DaemonRuntimeConfig {
  const dataDir =
    process.env.AGENTE_DATA_DIR || join(homedir(), ".agente-proactivo");
  const dbPath = process.env.AGENTE_DB_PATH || join(dataDir, "state.db");
  const worktreesRoot = join(dataDir, "worktrees");

  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  mkdirSync(worktreesRoot, { recursive: true });

  return {
    port: Number(process.env.AGENTE_PORT || 3742),
    dbPath,
    demoMode: process.env.AGENTE_DEMO_MODE === "1",
    worktreesRoot,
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

export function detectTailscaleIp(): string | null {
  if (process.env.AGENTE_TAILSCALE_IP) {
    return process.env.AGENTE_TAILSCALE_IP;
  }
  const nets = networkInterfaces();
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal && isTailscaleIpv4(entry.address)) {
        return entry.address;
      }
    }
  }
  return null;
}

export function buildRemoteAccessInfo(
  config: BotConfig,
  port: number,
): RemoteAccessInfo {
  const localUrl = `http://127.0.0.1:${port}`;
  const tailscaleIp = detectTailscaleIp();
  const tailscaleUrl = tailscaleIp ? `http://${tailscaleIp}:${port}` : null;
  const wsUrl = tailscaleIp ? `ws://${tailscaleIp}:${port}/ws` : null;

  return {
    enabled: config.tailscaleEnabled,
    localUrl,
    tailscaleIp,
    tailscaleUrl,
    wsUrl,
    token: config.remoteToken,
  };
}

export function detectAvailableClis(): Record<string, boolean> {
  const bins = ["gh", "git", "claude", "codex", "gemini", "opencode"];
  const result: Record<string, boolean> = {};
  for (const bin of bins) {
    result[bin] = Boolean(Bun.which(bin));
  }
  return result;
}
