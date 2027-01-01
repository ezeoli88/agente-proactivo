import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  evidenceNeeded,
  isPreferenceKey,
  isStyleKey,
  isTaskPriority,
  preferenceLabel,
  preferenceValue,
  type LifeDomain,
  type PreferenceAction,
  type PreferenceKey,
  type PreferenceState,
  type StyleKey,
  type TaskPriority,
} from "@agente-proactivo/shared";

// Only whole messages with a known meaning qualify. Never turn arbitrary text into instructions.
const phrases: [RegExp, StyleKey, string][] = [
  [
    /^(?:respuestas? (?:mas )?(?:breves?|cortas?|concisas?)|mas (?:breve|corto|conciso)|al grano)$/,
    "length",
    "short",
  ],
  [
    /^(?:(?:respuestas?|explicaciones?) (?:mas )?(?:largas?|detalladas?|completas?)|mas (?:detalles?|largo|detallado|desarrollo)|con mas detalle)$/,
    "length",
    "detailed",
  ],
  [/^(?:en |con |usa |usar )?(?:listas?|vinetas|bullets)$/, "format", "bullets"],
  [/^(?:en |con |usa |usar )?parrafos$/, "format", "paragraphs"],
  [/^(?:en )?(?:espanol|castellano)$/, "language", "es"],
  [/^(?:en )?ingles$/, "language", "en"],
  [/^(?:en )?portugues$/, "language", "pt"],
  [/^(?:sin|no uses|evita|no usar) emojis?$/, "emoji", "off"],
  [/^(?:con|usa|usar) emojis?$/, "emoji", "on"],
  [/^(?:(?:un |en )?tono |mas )?formal$/, "tone", "formal"],
  [/^(?:(?:un |en )?tono |mas )?(?:informal|casual)$/, "tone", "casual"],
];

function styleSignal(text: string) {
  if (text.length > 150 || /[\n\r]/.test(text)) return;
  const line = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "")
    .replace(/,? por favor$/, "");
  const persistent =
    /^(?:prefiero |siempre |a partir de ahora[, ]|de ahora en (?:mas|adelante)[, ]|recorda que prefiero |no uses emojis?$|evita emojis?$)/.test(
      line,
    ) ||
    /^(?:respondeme|responde|hablame) (?:siempre |en (?:espanol|castellano|ingles|portugues)$)/.test(
      line,
    );
  const request = line
    .replace(/^(?:a partir de ahora|de ahora en (?:mas|adelante)),? /, "")
    .replace(
      /^(?:recorda que )?prefiero (?:que (?:me )?(?:respondas|contestes|hables) |las |los )?/,
      "",
    )
    .replace(/^(?:siempre |mejor )/, "")
    .replace(/^(?:respondeme|responde|hablame|contesta|contestame) (?:siempre )?/, "");
  // A single word such as “inglés” could simply be an answer to a question.
  if (request === line && !/^(?:mas |sin |con |no uses |evita |usa |al grano$)/.test(line)) return;
  const match = phrases.find(([pattern]) => pattern.test(request));
  if (match) return { key: match[1], value: match[2], persistent };
}

type Profile = PreferenceState & { samples: Partial<Record<PreferenceKey, string[]>> };
const publicState = ({ enabled, revision, items }: Profile): PreferenceState => ({
  enabled,
  revision,
  items,
});
export class Preferences {
  onChange?: (state: PreferenceState) => void;
  constructor(private db: Database) {}

  private read(): Profile {
    const row = this.db.query("SELECT data FROM preference_profile WHERE id=1").get() as {
      data: string;
    } | null;
    return row ? JSON.parse(row.data) : { enabled: false, revision: "0", items: [], samples: {} };
  }

  snapshot() {
    return publicState(this.read());
  }

  private save(profile: Profile) {
    profile.revision = randomUUID();
    this.db
      .query("INSERT OR REPLACE INTO preference_profile(id,data) VALUES(1,?)")
      .run(JSON.stringify(profile));
    const state = publicState(profile);
    this.onChange?.(state);
    return state;
  }

  change(input: PreferenceAction & { revision: string }) {
    const p = this.read();
    if (input?.revision !== p.revision)
      throw new Error("Las preferencias cambiaron. Actualizá la vista y volvé a intentar.");
    if (input.action === "learning" && typeof input.enabled === "boolean") {
      p.enabled = input.enabled;
    } else if (input.action === "clear") {
      p.enabled = false;
      p.items = [];
      p.samples = {};
    } else if ("key" in input && isPreferenceKey(input.key)) {
      const { key } = input;
      const prev = p.items.find((item) => item.key === key);
      p.items = p.items.filter((item) => item.key !== key);
      delete p.samples[key];
      const updatedAt = new Date().toISOString();
      if (input.action === "set" && preferenceValue(key, input.value)) {
        p.items.push({
          key,
          value: input.value,
          source: "manual",
          status: "active",
          count: 1,
          updatedAt,
        });
      } else if (input.action === "confirm" && prev?.status === "suggested") {
        p.items.push({ ...prev, status: "active", updatedAt });
      } else if (input.action !== "forget" || !prev) {
        throw new Error("Revisá la preferencia y el valor elegido.");
      }
    } else throw new Error("Acción de preferencias inválida.");
    return this.save(p);
  }

  observeChat(text: string) {
    const p = this.read();
    if (!p.enabled) return;
    const signal = styleSignal(text);
    if (!signal) return;
    const { key, value, persistent } = signal;
    if (!persistent) {
      if (this.observe(p, key, value, "correction")) this.save(p);
      return;
    }
    const prev = p.items.find((item) => item.key === key);
    if (prev?.source === "manual") return;
    p.items = p.items.filter((item) => item.key !== key);
    p.items.push({
      key,
      value,
      source: "chat",
      status: "active",
      count: 1,
      updatedAt: new Date().toISOString(),
    });
    this.save(p);
  }

  observePriority(task: { domain: LifeDomain; id: string; priority: TaskPriority }) {
    const p = this.read();
    if (p.enabled && this.observe(p, `priority.${task.domain}`, task.priority, "priority", task.id))
      this.save(p);
  }

  observeDurations(
    tasks: { id: string; domain: LifeDomain }[],
    before: Record<string, number>,
    after: Record<string, number>,
  ) {
    const p = this.read();
    if (!p.enabled) return;
    let changed = false;
    for (const { id, domain } of tasks) {
      if (after[id] === before[id] || after[id] === undefined) continue;
      if (this.observe(p, `duration.${domain}`, String(after[id]), "duration", id)) changed = true;
    }
    if (changed) this.save(p);
  }

  private observe(
    p: Profile,
    key: PreferenceKey,
    value: string,
    source: "priority" | "duration" | "correction",
    id?: string,
  ) {
    const prev = p.items.find((item) => item.key === key);
    if (prev?.status === "active" || !preferenceValue(key, value)) return false;
    const same = prev?.value === value;
    const samples = same ? (p.samples[key] ?? []) : [];
    if (same && (prev.status === "suggested" || (id && samples.includes(id)))) return false;
    if (id) p.samples[key] = [...samples, id];
    const count = same ? prev.count + 1 : 1;
    p.items = p.items.filter((item) => item.key !== key);
    p.items.push({
      key,
      value,
      source,
      count,
      status: count >= evidenceNeeded(source) ? "suggested" : "observing",
      updatedAt: new Date().toISOString(),
    });
    return true;
  }

  priority(domain: LifeDomain): TaskPriority {
    const value = this.snapshot().items.find(
      (i) => i.status === "active" && i.key === `priority.${domain}`,
    )?.value;
    return value && isTaskPriority(value) ? value : "normal";
  }

  durations() {
    const result = new Map<string, number>();
    for (const item of this.snapshot().items) {
      if (
        item.status === "active" &&
        item.key.startsWith("duration.") &&
        preferenceValue(item.key, item.value)
      )
        result.set(item.key.split(".")[1], Number(item.value));
    }
    return result;
  }

  promptContext() {
    const lines: string[] = [];
    for (const { key, value, status } of this.snapshot().items) {
      if (status !== "active" || !isStyleKey(key)) continue;
      const label = preferenceValue(key, value);
      if (label) lines.push(`${preferenceLabel(key)}: ${label}`);
    }
    return lines.length
      ? `[Preferencias de estilo para la respuesta visible, salvo pedido distinto del usuario. Conservá intactos los protocolos y permisos.]\n${lines.join(" · ")}`
      : "";
  }
}
