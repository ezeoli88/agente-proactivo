import { notifyAndroid } from "./androidBridge";
import type { AlertInteraction } from "@agente-proactivo/shared";

/**
 * Dispatches a native Android notification, Windows Toast via Tauri v2,
 * or browser Notification fallback in web dev mode.
 */
export async function sendDesktopNotification(
  title: string,
  body: string,
  id?: number,
  interaction?: AlertInteraction,
): Promise<void> {
  if (notifyAndroid(title, body, id, interaction)) {
    return;
  }

  const isTauri =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

  if (isTauri) {
    try {
      const mod = await import("@tauri-apps/plugin-notification");
      let granted = await mod.isPermissionGranted();
      if (!granted) {
        const perm = await mod.requestPermission();
        granted = perm === "granted";
      }
      if (granted) {
        mod.sendNotification({ title, body });
      }
      return;
    } catch {
      // fall through to web notification fallback
    }
  }

  if (typeof Notification !== "undefined") {
    if (Notification.permission === "granted") {
      new Notification(title, { body });
    } else if (Notification.permission === "default") {
      const perm = await Notification.requestPermission();
      if (perm === "granted") {
        new Notification(title, { body });
      }
    }
  }
}
