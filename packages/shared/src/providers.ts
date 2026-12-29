import type {
  BotConfig,
  EffortLevel,
  ModelCatalogMap,
  ModelOption,
  ProviderId,
  ProviderModelCatalog,
} from "./types";

export interface ProviderSpec {
  id: ProviderId;
  label: string;
  binary: string;
  models: readonly ModelOption[];
  defaultModel: string;
}

export const EFFORT_ORDER: readonly EffortLevel[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
];

const CLAUDE_DEFAULT_EFFORTS: EffortLevel[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

const CODEX_DEFAULT_EFFORTS: EffortLevel[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
];

export const PROVIDERS: Record<ProviderId, ProviderSpec> = {
  claude: {
    id: "claude",
    label: "Claude Code",
    binary: "claude",
    models: [
      {
        id: "opus",
        label: "Opus",
        hint: "latest",
        supportedEfforts: [...CLAUDE_DEFAULT_EFFORTS],
        defaultEffort: "medium",
      },
      {
        id: "fable",
        label: "Fable",
        hint: "latest",
        supportedEfforts: [...CLAUDE_DEFAULT_EFFORTS],
        defaultEffort: "medium",
      },
      {
        id: "sonnet",
        label: "Sonnet",
        hint: "latest",
        supportedEfforts: [...CLAUDE_DEFAULT_EFFORTS],
        defaultEffort: "medium",
      },
      {
        id: "haiku",
        label: "Haiku",
        hint: "latest",
        supportedEfforts: [...CLAUDE_DEFAULT_EFFORTS],
        defaultEffort: "medium",
      },
    ],
    defaultModel: "opus",
  },
  codex: {
    id: "codex",
    label: "Codex CLI",
    binary: "codex",
    models: [
      {
        id: "gpt-6.3-astra",
        label: "GPT-6.3-Astra",
        supportedEfforts: [...CODEX_DEFAULT_EFFORTS],
        defaultEffort: "low",
      },
      {
        id: "gpt-6.2-astra",
        label: "GPT-6.2-Astra",
        supportedEfforts: [...CODEX_DEFAULT_EFFORTS],
        defaultEffort: "low",
      },
      {
        id: "gpt-6.2-sol",
        label: "GPT-6.2-Sol",
        supportedEfforts: [...CODEX_DEFAULT_EFFORTS],
        defaultEffort: "low",
      },
    ],
    defaultModel: "gpt-6.3-astra",
  },
  agy: {
    id: "agy",
    label: "Antigravity CLI",
    binary: "agy",
    models: [
      {
        id: "gemini-4-neon",
        label: "Gemini Neon",
        supportedEfforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "high",
        effortModelIds: {
          low: "gemini-4-neon-low",
          medium: "gemini-4-neon-medium",
          high: "gemini-4-neon-high",
          xhigh: "gemini-4-neon-xhigh",
        },
      },
      {
        id: "gemini-4-carbon",
        label: "Gemini Carbon",
        supportedEfforts: ["low", "medium", "high"],
        defaultEffort: "medium",
        effortModelIds: {
          low: "gemini-4-carbon-low",
          medium: "gemini-4-carbon-medium",
          high: "gemini-4-carbon-high",
        },
      },
      {
        id: "gemini-4-hydrogen",
        label: "Gemini Hydrogen",
        supportedEfforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "high",
        effortModelIds: {
          low: "gemini-4-hydrogen-low",
          medium: "gemini-4-hydrogen-medium",
          high: "gemini-4-hydrogen-high",
          xhigh: "gemini-4-hydrogen-xhigh",
        },
      },
      {
        id: "gemini-pro-orchestrator-neon",
        label: "Orchestrator (Neon)",
        supportedEfforts: [],
      },
    ],
    defaultModel: "gemini-4-neon",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    binary: "opencode",
    models: [
      {
        id: "opencode/big-pickle",
        label: "big-pickle",
        hint: "opencode",
        supportedEfforts: [],
      },
    ],
    defaultModel: "opencode/big-pickle",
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
  { id: "xhigh", label: "Extra", hint: "muy profundo" },
  { id: "max", label: "Máximo", hint: "extendido" },
  { id: "ultra", label: "Ultra", hint: "extremo" },
];

export function isEffortLevel(value: string): value is EffortLevel {
  return (EFFORT_ORDER as readonly string[]).includes(value);
}

export function isProviderId(value: string): value is ProviderId {
  return value === "claude" || value === "codex" || value === "agy" || value === "opencode";
}

export function effortLabel(level: EffortLevel): string {
  return EFFORTS.find((e) => e.id === level)?.label ?? "Alto";
}

/**
 * Returns the effective provider/model/effort to use when spawning a new worker thread.
 * Defaults to mirroring the main orchestrator agent when `threadUseMainModel` is true.
 */
export function getEffectiveThreadModelConfig(config: BotConfig): {
  provider: ProviderId;
  model: string;
  effort: EffortLevel;
} {
  if (config.threadUseMainModel) {
    return {
      provider: config.provider,
      model: config.model,
      effort: config.effort,
    };
  }
  return {
    provider: config.threadProvider,
    model: config.threadModel,
    effort: config.threadEffort,
  };
}

export function createFallbackProviderCatalog(
  provider: ProviderId,
  error?: string,
): ProviderModelCatalog {
  const spec = PROVIDERS[provider];
  return {
    provider,
    models: spec.models.map((m) => ({
      ...m,
      supportedEfforts: [...m.supportedEfforts],
      effortModelIds: m.effortModelIds ? { ...m.effortModelIds } : undefined,
    })),
    defaultModel: spec.defaultModel,
    source: "fallback",
    updatedAt: new Date().toISOString(),
    error,
  };
}

export function createFallbackCatalogMap(): ModelCatalogMap {
  return {
    claude: createFallbackProviderCatalog("claude"),
    codex: createFallbackProviderCatalog("codex"),
    agy: createFallbackProviderCatalog("agy"),
    opencode: createFallbackProviderCatalog("opencode"),
  };
}

export function getProviderCatalog(
  provider: ProviderId,
  catalogs?: Partial<ModelCatalogMap>,
): ProviderModelCatalog {
  const cat = catalogs?.[provider];
  if (cat && cat.models.length > 0) return cat;
  return createFallbackProviderCatalog(provider);
}

export function findModelOption(
  provider: ProviderId,
  modelId: string,
  catalogs?: Partial<ModelCatalogMap>,
): ModelOption | undefined {
  const cat = getProviderCatalog(provider, catalogs);
  return cat.models.find(
    (m) =>
      m.id === modelId ||
      (m.effortModelIds && Object.values(m.effortModelIds).includes(modelId)),
  );
}

export function normalizeEffortForModel(
  effort: EffortLevel,
  model?: ModelOption,
): EffortLevel {
  if (!model || model.supportedEfforts.length === 0) return effort;
  if (model.supportedEfforts.includes(effort)) return effort;

  const targetIdx = EFFORT_ORDER.indexOf(effort);
  let best = model.defaultEffort && model.supportedEfforts.includes(model.defaultEffort)
    ? model.defaultEffort
    : model.supportedEfforts[0];
  let bestDist = Number.POSITIVE_INFINITY;

  for (const candidate of model.supportedEfforts) {
    const dist = Math.abs(EFFORT_ORDER.indexOf(candidate) - targetIdx);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

const LEGACY_CLAUDE_ALIASES: Record<string, string> = {
  "opus-4-6": "opus",
  "sonnet-4-6": "sonnet",
  "haiku-4-5": "haiku",
  "claude-sonnet-4-6": "sonnet",
};

const AGY_VARIANT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh|max)$/;

/**
 * Resolves the exact CLI --model argument and optional --effort flag for a
 * provider/model/effort combination using the live catalog when available.
 */
export function resolveCliModelInvocation(
  provider: ProviderId,
  model: string,
  effort: EffortLevel,
  catalogs?: Partial<ModelCatalogMap>,
): { modelArg: string; effortArg: EffortLevel | null } {
  const option = findModelOption(provider, model, catalogs);

  if (provider === "agy") {
    if (option?.effortModelIds && Object.keys(option.effortModelIds).length > 0) {
      const normalized = normalizeEffortForModel(effort, option);
      const exactSlug =
        option.effortModelIds[normalized] ??
        Object.values(option.effortModelIds).find(Boolean);
      if (exactSlug) {
        return { modelArg: exactSlug, effortArg: null };
      }
    }
    if (option && option.supportedEfforts.length === 0) {
      return { modelArg: option.id, effortArg: null };
    }
    if (AGY_VARIANT_SUFFIX_RE.test(model)) {
      return { modelArg: model, effortArg: null };
    }
    const clampedEffort: EffortLevel = effort === "ultra" ? "max" : effort;
    return { modelArg: model, effortArg: clampedEffort };
  }

  if (provider === "claude") {
    const mapped = LEGACY_CLAUDE_ALIASES[model] ?? model;
    const claudeOpt = findModelOption("claude", mapped, catalogs) ?? option;
    if (claudeOpt && claudeOpt.supportedEfforts.length === 0) {
      return { modelArg: mapped, effortArg: null };
    }
    const clamped = claudeOpt
      ? normalizeEffortForModel(effort, claudeOpt)
      : effort === "ultra"
        ? "max"
        : effort;
    return { modelArg: mapped, effortArg: clamped };
  }

  if (provider === "codex") {
    if (option && option.supportedEfforts.length === 0) {
      return { modelArg: model, effortArg: null };
    }
    const normalized = option ? normalizeEffortForModel(effort, option) : effort;
    return { modelArg: model, effortArg: normalized };
  }

  // opencode
  return { modelArg: model, effortArg: null };
}
