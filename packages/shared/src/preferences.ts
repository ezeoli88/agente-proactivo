import { isLifeDomain, lifeDomainLabel } from "./life";
import type { LifeDomain } from "./types";

export const styleOptions = {
  length: { short: "Respuestas breves", detailed: "Respuestas detalladas" },
  format: { bullets: "Viñetas", paragraphs: "Párrafos" },
  language: { es: "Español", en: "Inglés", pt: "Portugués" },
  emoji: { off: "Sin emojis", on: "Con emojis" },
  tone: { formal: "Formal", casual: "Informal" },
};
export type StyleKey = keyof typeof styleOptions;
export type PreferenceKey = StyleKey | `priority.${LifeDomain}` | `duration.${LifeDomain}`;
export const priorityOptions = { high: "Alta", normal: "Normal", low: "Baja" };
export const styleLabels: Record<StyleKey, string> = {
  length: "Extensión",
  format: "Formato",
  language: "Idioma",
  emoji: "Emojis",
  tone: "Tono",
};
export function preferenceLabel(key: PreferenceKey) {
  if (isStyleKey(key)) return styleLabels[key];
  const [kind, domain] = key.split(".");
  return `${kind === "priority" ? "Prioridad" : "Duración"} · ${lifeDomainLabel(domain as LifeDomain)}`;
}
export function isStyleKey(s: string): s is StyleKey {
  return Object.hasOwn(styleOptions, s);
}
export function isPreferenceKey(key: unknown): key is PreferenceKey {
  if (typeof key !== "string") return false;
  if (isStyleKey(key)) return true;
  const [kind, domain, ...more] = key.split(".");
  return (kind === "priority" || kind === "duration") && isLifeDomain(domain) && !more.length;
}
export function preferenceOptions(key: PreferenceKey): Record<string, string> | null {
  return isStyleKey(key) ? styleOptions[key] : key.startsWith("priority.") ? priorityOptions : null;
}
export function preferenceValue(key: PreferenceKey, value: string): string | null {
  if (typeof value !== "string") return null;
  const options = preferenceOptions(key);
  if (options) return Object.hasOwn(options, value) ? options[value] : null;
  return /^[1-9]\d{0,2}$/.test(value) && +value >= 5 && +value <= 480 ? `${value} min` : null;
}

export type PreferenceSource = "chat" | "correction" | "priority" | "duration" | "manual";
export type PreferenceItem = {
  key: PreferenceKey;
  value: string;
  source: PreferenceSource;
  status: "observing" | "suggested" | "active";
  count: number;
  updatedAt: string;
};
export type PreferenceState = {
  enabled: boolean;
  revision: string;
  items: PreferenceItem[];
};
export type PreferenceAction =
  | { action: "learning"; enabled: boolean }
  | { action: "set"; key: PreferenceKey; value: string }
  | { action: "confirm" | "forget"; key: PreferenceKey }
  | { action: "clear" };
export const evidenceNeeded = (source: PreferenceSource) => (source === "correction" ? 2 : 3);
