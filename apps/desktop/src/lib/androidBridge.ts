import type { AlertInteraction } from "@agente-proactivo/shared";

interface AgenteAndroidBridge {
  notifyInteractive?: (title: string, body: string, id: number, interaction: string) => void;
  getPairingConfig?: () => string;
  savePairingConfig?: (url: string, token: string) => void;
  openPairingScreen?: () => void;
  notify?: (title: string, body: string) => void;
  notifyWithId?: (title: string, body: string, id: number) => void;
  setTheme?: (isDark: boolean) => void;
  getPlatform?: () => string;
}

declare global {
  interface Window {
    AgenteAndroid?: AgenteAndroidBridge;
  }
}

export function isAndroidApp(): boolean {
  return typeof window !== "undefined" && typeof window.AgenteAndroid === "object" && window.AgenteAndroid !== null;
}

export function getAndroidPairingConfig(): { url: string; token: string } | null {
  if (!isAndroidApp()) return null;
  try {
    const raw = window.AgenteAndroid?.getPairingConfig?.();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { url?: string; token?: string };
    if (parsed.url) {
      return {
        url: parsed.url.trim().replace(/\/+$/, ""),
        token: (parsed.token ?? "").trim(),
      };
    }
  } catch {
    // ignore malformed bridge JSON
  }
  return null;
}

export function saveAndroidPairingConfig(url: string, token: string): void {
  if (!isAndroidApp()) return;
  try {
    window.AgenteAndroid?.savePairingConfig?.(url, token);
  } catch {
    // ignore bridge errors
  }
}

export function openAndroidPairingScreen(): void {
  if (!isAndroidApp()) return;
  try {
    window.AgenteAndroid?.openPairingScreen?.();
  } catch {
    // ignore
  }
}

export function setAndroidTheme(isDark: boolean): void {
  if (!isAndroidApp()) return;
  try {
    window.AgenteAndroid?.setTheme?.(isDark);
  } catch {
    // ignore
  }
}

export function notifyAndroid(
  title: string,
  body: string,
  id?: number,
  interaction?: AlertInteraction,
): boolean {
  if (!isAndroidApp()) return false;
  try {
    if (id && interaction && window.AgenteAndroid?.notifyInteractive) {
      window.AgenteAndroid.notifyInteractive(title, body, id, JSON.stringify(interaction));
    } else if (typeof id === "number" && id > 0 && window.AgenteAndroid?.notifyWithId) {
      window.AgenteAndroid.notifyWithId(title, body, id);
    } else {
      window.AgenteAndroid?.notify?.(title, body);
    }
    return true;
  } catch {
    return false;
  }
}
