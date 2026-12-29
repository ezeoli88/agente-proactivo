import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createFallbackCatalogMap,
  createFallbackProviderCatalog,
  EFFORT_ORDER,
  isEffortLevel,
  type EffortLevel,
  type ModelCatalogMap,
  type ModelOption,
  type ProviderId,
  type ProviderModelCatalog,
} from "@agente-proactivo/shared";
import { runCommand } from "./spawn";

const AGY_VARIANT_RE = /^(.+)-(low|medium|high|xhigh|max)$/i;
const AGY_LABEL_EFFORT_RE = /\s*\((Low|Medium|High|XHigh|Max)\)\s*$/i;
const CLAUDE_FAMILY_ALIASES = new Set(["opus", "fable", "sonnet", "haiku"]);

function sortEfforts(values: Iterable<EffortLevel>): EffortLevel[] {
  const unique = new Set<EffortLevel>(values);
  return EFFORT_ORDER.filter((level) => unique.has(level));
}

/**
 * Parses `agy models` stdout (`<slug>\t<Display Name>`), grouping effort-suffixed
 * variants (e.g. `gemini-4-neon-low/medium/high/xhigh`) into clean model entries
 * with exact per-effort CLI slugs.
 */
export function parseAgyModelsOutput(stdout: string): {
  models: ModelOption[];
  defaultModel: string;
} {
  const groups = new Map<
    string,
    {
      id: string;
      label: string;
      efforts: Set<EffortLevel>;
      effortModelIds: Partial<Record<EffortLevel, string>>;
      hasVariants: boolean;
    }
  >();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("Fetching ")) continue;

    let slug: string;
    let displayName: string;
    const tabIdx = line.indexOf("\t");
    if (tabIdx !== -1) {
      slug = line.slice(0, tabIdx).trim();
      displayName = line.slice(tabIdx + 1).trim();
    } else {
      const m = /^(\S+)\s+(.+)$/.exec(line);
      if (!m) continue;
      slug = m[1].trim();
      displayName = m[2].trim();
    }
    if (!slug) continue;

    const variantMatch = AGY_VARIANT_RE.exec(slug);
    if (variantMatch) {
      const baseId = variantMatch[1];
      const effort = variantMatch[2].toLowerCase();
      if (!isEffortLevel(effort)) continue;

      const baseLabel =
        displayName.replace(AGY_LABEL_EFFORT_RE, "").trim() || baseId;
      let group = groups.get(baseId);
      if (!group) {
        group = {
          id: baseId,
          label: baseLabel,
          efforts: new Set<EffortLevel>(),
          effortModelIds: {},
          hasVariants: true,
        };
        groups.set(baseId, group);
      }
      group.efforts.add(effort);
      group.effortModelIds[effort] = slug;
    } else {
      if (!groups.has(slug)) {
        groups.set(slug, {
          id: slug,
          label: displayName || slug,
          efforts: new Set<EffortLevel>(),
          effortModelIds: {},
          hasVariants: false,
        });
      }
    }
  }

  const models: ModelOption[] = [];
  for (const g of groups.values()) {
    const supportedEfforts = sortEfforts(g.efforts);
    const defaultEffort: EffortLevel | undefined = supportedEfforts.includes("high")
      ? "high"
      : supportedEfforts.includes("medium")
        ? "medium"
        : supportedEfforts[0];

    models.push({
      id: g.id,
      label: g.label,
      supportedEfforts,
      defaultEffort,
      effortModelIds: g.hasVariants ? g.effortModelIds : undefined,
    });
  }

  return {
    models,
    defaultModel: models[0]?.id ?? "gemini-4-neon",
  };
}

/**
 * Parses JSON output from `codex debug models` or `~/.codex/models_cache.json`.
 */
export function parseCodexModelsJson(rawJson: string): {
  models: ModelOption[];
  defaultModel: string;
} {
  const parsed = JSON.parse(rawJson) as {
    models?: Array<{
      slug?: string;
      display_name?: string;
      visibility?: string;
      priority?: number;
      default_reasoning_level?: string;
      supported_reasoning_levels?: Array<{ effort?: string }>;
    }>;
  };

  const list = Array.isArray(parsed.models) ? parsed.models : [];
  const hasVisibility = list.some((m) => typeof m.visibility === "string");
  const visible = list
    .filter((m) => Boolean(m.slug) && (!hasVisibility || m.visibility === "list"))
    .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999));

  const models: ModelOption[] = visible.map((m) => {
    const slug = String(m.slug);
    const rawEfforts = (m.supported_reasoning_levels ?? [])
      .map((r) => String(r.effort ?? "").toLowerCase())
      .filter(isEffortLevel);
    const supportedEfforts = sortEfforts(rawEfforts);
    const rawDef = String(m.default_reasoning_level ?? "").toLowerCase();
    const defaultEffort: EffortLevel | undefined =
      isEffortLevel(rawDef) && supportedEfforts.includes(rawDef)
        ? rawDef
        : supportedEfforts[0];

    return {
      id: slug,
      label: m.display_name?.trim() || slug,
      supportedEfforts,
      defaultEffort,
    };
  });

  return {
    models,
    defaultModel: models[0]?.id ?? "gpt-6.3-astra",
  };
}

/**
 * Parses the `control_response` emitted by Claude Code in `stream-json` mode
 * when sent an `initialize` control_request (live account catalog, 0 tokens).
 */
export function parseClaudeInitializeOutput(stdout: string): {
  models: ModelOption[];
  defaultModel: string;
} {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (obj.type !== "control_response") continue;
    const outer = obj.response as Record<string, unknown> | undefined;
    const inner = outer?.response as Record<string, unknown> | undefined;
    const rawModels = inner?.models;
    if (!Array.isArray(rawModels)) continue;

    type ClaudeInitModel = {
      value?: string;
      resolvedModel?: string;
      displayName?: string;
      overflow?: boolean;
      supportsEffort?: boolean;
      supportedEffortLevels?: string[];
    };

    const typed = rawModels as ClaudeInitModel[];
    const defaultEntry = typed.find((m) => m.value === "default");
    const defaultResolved = defaultEntry?.resolvedModel;

    const primary = typed.filter(
      (m) => Boolean(m.value) && m.value !== "default" && !m.overflow,
    );
    const chosen =
      primary.length > 0
        ? primary
        : typed.filter((m) => Boolean(m.value) && m.value !== "default");

    const models: ModelOption[] = chosen.map((m) => {
      const value = String(m.value);
      const resolved = m.resolvedModel?.trim();
      const rawEfforts = Array.isArray(m.supportedEffortLevels)
        ? m.supportedEffortLevels
            .map((e) => String(e).toLowerCase())
            .filter(isEffortLevel)
        : m.supportsEffort === false
          ? []
          : (["low", "medium", "high", "xhigh", "max"] as EffortLevel[]);
      const supportedEfforts = sortEfforts(rawEfforts);
      const defaultEffort: EffortLevel | undefined = supportedEfforts.includes("medium")
        ? "medium"
        : supportedEfforts[0];

      return {
        id: value,
        label: m.displayName?.trim() || value,
        hint: resolved && resolved !== value ? resolved : undefined,
        supportedEfforts,
        defaultEffort,
      };
    });

    const matchedDefault = defaultResolved
      ? models.find((m) => m.hint === defaultResolved || m.id === defaultResolved)
      : undefined;

    return {
      models,
      defaultModel: matchedDefault?.id ?? models[0]?.id ?? "opus",
    };
  }

  return { models: [], defaultModel: "opus" };
}

/**
 * Parses `~/.claude/cache/model-catalog/*-cc.json` as an instant local cache fallback.
 */
export function parseClaudeCatalogCacheJson(rawJson: string): {
  models: ModelOption[];
  defaultModel: string;
} {
  const parsed = JSON.parse(rawJson) as {
    catalog?: {
      config?: {
        models?: Array<{
          id?: string;
          name?: string;
          section?: string;
          disabled?: boolean;
          runtime?: {
            family?: string;
            effort_levels?: string[];
            default_effort?: string;
          };
        }>;
      };
    };
  };

  const list = parsed.catalog?.config?.models ?? [];
  const main = list.filter(
    (m) => Boolean(m.id) && m.section === "main" && !m.disabled,
  );
  const usedIds = new Set<string>();

  const models: ModelOption[] = main.map((m) => {
    const fullId = String(m.id);
    const family = m.runtime?.family?.toLowerCase();
    const id =
      family && CLAUDE_FAMILY_ALIASES.has(family) && !usedIds.has(family)
        ? family
        : fullId;
    usedIds.add(id);

    const rawEfforts = (m.runtime?.effort_levels ?? [])
      .map((e) => e.toLowerCase())
      .filter(isEffortLevel);
    const supportedEfforts = sortEfforts(rawEfforts);
    const rawDef = m.runtime?.default_effort?.toLowerCase() ?? "";
    const defaultEffort: EffortLevel | undefined =
      isEffortLevel(rawDef) && supportedEfforts.includes(rawDef)
        ? rawDef
        : supportedEfforts[0];

    return {
      id,
      label: m.name?.trim() || fullId,
      hint: id !== fullId ? fullId : undefined,
      supportedEfforts,
      defaultEffort,
    };
  });

  return {
    models,
    defaultModel: models[0]?.id ?? "opus",
  };
}

/**
 * Parses `opencode models` stdout (`provider/model` per line).
 */
export function parseOpenCodeModelsOutput(stdout: string): {
  models: ModelOption[];
  defaultModel: string;
} {
  const seen = new Set<string>();
  const models: ModelOption[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const slug = rawLine.trim();
    if (!slug || !slug.includes("/") || /\s/.test(slug)) continue;
    if (seen.has(slug)) continue;
    seen.add(slug);

    const slash = slug.indexOf("/");
    const hint = slug.slice(0, slash);
    const label = slug.slice(slash + 1);
    models.push({
      id: slug,
      label: label || slug,
      hint,
      supportedEfforts: [],
    });
  }

  return {
    models,
    defaultModel: models[0]?.id ?? "opencode/big-pickle",
  };
}

function readLocalClaudeCache(): ProviderModelCatalog | null {
  try {
    const dir = join(homedir(), ".claude", "cache", "model-catalog");
    if (!existsSync(dir)) return null;
    const files = readdirSync(dir)
      .filter((name) => name.endsWith("-cc.json") && !name.endsWith(".badges.json"))
      .map((name) => {
        const full = join(dir, name);
        return { full, mtimeMs: statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    if (files.length === 0) return null;
    const raw = readFileSync(files[0].full, "utf8");
    const parsed = parseClaudeCatalogCacheJson(raw);
    if (parsed.models.length === 0) return null;
    return {
      provider: "claude",
      models: parsed.models,
      defaultModel: parsed.defaultModel,
      source: "cache",
      updatedAt: new Date(files[0].mtimeMs).toISOString(),
    };
  } catch {
    return null;
  }
}

function readLocalCodexCache(): ProviderModelCatalog | null {
  try {
    const file = join(homedir(), ".codex", "models_cache.json");
    if (!existsSync(file)) return null;
    const raw = readFileSync(file, "utf8");
    const parsed = parseCodexModelsJson(raw);
    if (parsed.models.length === 0) return null;
    return {
      provider: "codex",
      models: parsed.models,
      defaultModel: parsed.defaultModel,
      source: "cache",
      updatedAt: new Date(statSync(file).mtimeMs).toISOString(),
    };
  } catch {
    return null;
  }
}

async function discoverClaudeModels(): Promise<ProviderModelCatalog> {
  const now = new Date().toISOString();
  if (Bun.which("claude")) {
    try {
      const initReq =
        JSON.stringify({
          type: "control_request",
          request_id: "init_models",
          request: { subtype: "initialize" },
        }) + "\n";

      const res = await runCommand(
        "claude",
        [
          "-p",
          "--input-format",
          "stream-json",
          "--output-format",
          "stream-json",
          "--verbose",
        ],
        {
          stdin: initReq,
          timeoutMs: 15_000,
          maxOutputBytes: 2 * 1024 * 1024,
        },
      );

      const parsed = parseClaudeInitializeOutput(res.stdout);
      if (parsed.models.length > 0) {
        return {
          provider: "claude",
          models: parsed.models,
          defaultModel: parsed.defaultModel,
          source: "live",
          updatedAt: now,
        };
      }
    } catch {
      // fall through to local cache
    }
  }

  const cached = readLocalClaudeCache();
  if (cached) return cached;
  return createFallbackProviderCatalog("claude");
}

async function discoverCodexModels(): Promise<ProviderModelCatalog> {
  const now = new Date().toISOString();
  if (Bun.which("codex")) {
    for (const args of [
      ["debug", "models"],
      ["debug", "models", "--bundled"],
    ]) {
      try {
        const res = await runCommand("codex", args, {
          timeoutMs: 15_000,
          maxOutputBytes: 8 * 1024 * 1024,
        });
        if (res.exitCode === 0 && res.stdout.trim()) {
          const parsed = parseCodexModelsJson(res.stdout);
          if (parsed.models.length > 0) {
            return {
              provider: "codex",
              models: parsed.models,
              defaultModel: parsed.defaultModel,
              source: args.includes("--bundled") ? "cache" : "live",
              updatedAt: now,
            };
          }
        }
      } catch {
        // try next fallback
      }
    }
  }

  const cached = readLocalCodexCache();
  if (cached) return cached;
  return createFallbackProviderCatalog("codex");
}

async function discoverAgyModels(): Promise<ProviderModelCatalog> {
  const now = new Date().toISOString();
  if (Bun.which("agy")) {
    try {
      const res = await runCommand("agy", ["models"], {
        timeoutMs: 15_000,
        maxOutputBytes: 512 * 1024,
      });
      if (res.exitCode === 0 && res.stdout.trim()) {
        const parsed = parseAgyModelsOutput(res.stdout);
        if (parsed.models.length > 0) {
          return {
            provider: "agy",
            models: parsed.models,
            defaultModel: parsed.defaultModel,
            source: "live",
            updatedAt: now,
          };
        }
      }
    } catch {
      // fallback below
    }
  }

  return createFallbackProviderCatalog("agy");
}

async function discoverOpenCodeModels(): Promise<ProviderModelCatalog> {
  const now = new Date().toISOString();
  if (Bun.which("opencode")) {
    try {
      const res = await runCommand("opencode", ["models"], {
        timeoutMs: 15_000,
        maxOutputBytes: 2 * 1024 * 1024,
      });
      if (res.exitCode === 0 && res.stdout.trim()) {
        const parsed = parseOpenCodeModelsOutput(res.stdout);
        if (parsed.models.length > 0) {
          return {
            provider: "opencode",
            models: parsed.models,
            defaultModel: parsed.defaultModel,
            source: "live",
            updatedAt: now,
          };
        }
      }
    } catch {
      // fallback below
    }
  }

  return createFallbackProviderCatalog("opencode");
}

export class ModelRegistry {
  private catalogs: ModelCatalogMap;
  private inflight: Promise<ModelCatalogMap> | null = null;

  constructor(
    private readonly opts: {
      demoMode?: boolean;
      useLocalCaches?: boolean;
      onUpdated?: (catalogs: ModelCatalogMap) => void;
    } = {},
  ) {
    this.catalogs = createFallbackCatalogMap();
    if (opts.useLocalCaches !== false && !opts.demoMode) {
      const claudeCached = readLocalClaudeCache();
      if (claudeCached) this.catalogs.claude = claudeCached;
      const codexCached = readLocalCodexCache();
      if (codexCached) this.catalogs.codex = codexCached;
    }
  }

  getCatalogs(): ModelCatalogMap {
    return this.catalogs;
  }

  getProviderCatalog(provider: ProviderId): ProviderModelCatalog {
    return this.catalogs[provider];
  }

  async refreshAll(): Promise<ModelCatalogMap> {
    if (this.opts.demoMode) {
      return this.catalogs;
    }
    if (this.inflight) return this.inflight;

    this.inflight = (async () => {
      const [claude, codex, agy, opencode] = await Promise.all([
        discoverClaudeModels(),
        discoverCodexModels(),
        discoverAgyModels(),
        discoverOpenCodeModels(),
      ]);

      this.catalogs = { claude, codex, agy, opencode };
      this.opts.onUpdated?.(this.catalogs);
      return this.catalogs;
    })().finally(() => {
      this.inflight = null;
    });

    return this.inflight;
  }
}
