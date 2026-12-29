import type { EffortLevel, ProviderId } from "./types";

export interface ProviderSpec {
  id: ProviderId;
  label: string;
  binary: string;
  models: readonly string[];
  defaultModel: string;
}

export const PROVIDERS: Record<ProviderId, ProviderSpec> = {
  claude: {
    id: "claude",
    label: "Claude Code",
    binary: "claude",
    models: ["opus-4-6", "sonnet-4-6", "haiku-4-5"],
    defaultModel: "sonnet-4-6",
  },
  codex: {
    id: "codex",
    label: "Codex CLI",
    binary: "codex",
    models: ["gpt-5.4", "gpt-5.3-codex", "o3"],
    defaultModel: "gpt-5.4",
  },
  gemini: {
    id: "gemini",
    label: "Gemini CLI",
    binary: "gemini",
    models: ["gemini-2.5-pro", "gemini-2.5-flash"],
    defaultModel: "gemini-2.5-pro",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    binary: "opencode",
    models: ["sonnet-4-6", "gpt-5.4", "gemini-2.5-pro"],
    defaultModel: "sonnet-4-6",
  },
};

export const PROVIDER_LIST: readonly ProviderSpec[] = Object.values(PROVIDERS);

export interface EffortSpec {
  id: EffortLevel;
  label: string;
  hint: string;
}

export const EFFORTS: readonly EffortSpec[] = [
  { id: "low", label: "Bajo", hint: "rápido" },
  { id: "medium", label: "Medio", hint: "balanceado" },
  { id: "high", label: "Alto", hint: "profundo" },
  { id: "max", label: "Máximo", hint: "extendido" },
];

export function effortLabel(level: EffortLevel): string {
  return EFFORTS.find((e) => e.id === level)?.label ?? "Alto";
}

/**
 * Maps friendly short model names to CLI flags where needed.
 */
export function resolveCliModelArg(provider: ProviderId, model: string): string {
  if (provider === "claude") {
    if (model === "opus-4-6") return "claude-opus-4-6";
    if (model === "sonnet-4-6") return "claude-sonnet-4-6";
    if (model === "haiku-4-5") return "claude-haiku-4-5";
  }
  return model;
}
