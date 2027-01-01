import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { MemoryFile, MemoryFileName } from "@agente-proactivo/shared";

interface MemoryFileSpec {
  name: MemoryFileName;
  title: string;
  description: string;
  seed: string;
}

const MEMORY_SPECS: readonly MemoryFileSpec[] = [
  {
    name: "AGENTS.md",
    title: "Reglas y principios",
    description: "Convenciones operativas y reglas aprendidas para el agente.",
    seed: "# Reglas del agente\n\n<!-- Anota aquí reglas operativas que el agente debe respetar siempre. -->\n",
  },
  {
    name: "personal.md",
    title: "Vida personal y personas",
    description: "Personas clave, cumpleaños, médicos, trámites y datos personales recurrentes.",
    seed: "# Vida personal\n\n<!-- Personas importantes, fechas clave, médicos, trámites y contexto personal útil. -->\n",
  },
  {
    name: "routines.md",
    title: "Hábitos y briefings",
    description: "Horarios, rutinas diarias, preferencias de briefing, agenda y correos.",
    seed: "# Hábitos y briefings\n\n<!-- Ej.: briefing matutino a las 08:30, priorizar mails de clientes/salud, bloques de foco a la mañana. -->\n",
  },
  {
    name: "projects.md",
    title: "Proyectos",
    description: "Conocimiento vivo de repositorios, arquitectura y fallos recurrentes.",
    seed: "# Proyectos\n\n<!-- Dreaming irá consolidando aquí hallazgos útiles sobre tus repos y PRs. -->\n",
  },
  {
    name: "preferences.md",
    title: "Preferencias y tono",
    description: "Estilo de respuestas, idioma, flujo de PRs y herramientas preferidas.",
    seed: "# Preferencias\n\n<!-- Ej.: respuestas directas en español, squash merge, usar Bun para tests. -->\n",
  },
  {
    name: "feedback.md",
    title: "Feedback reciente",
    description: "Aprobaciones, rechazos y correcciones registradas automáticamente.",
    seed: "# Feedback\n\n<!-- Señales recientes consumidas por Dreaming. -->\n",
  },
];

const ALLOWED_NAMES = new Set<string>(MEMORY_SPECS.map((s) => s.name));

export function isMemoryFileName(name: string): name is MemoryFileName {
  return ALLOWED_NAMES.has(name);
}

const SPEC_BY_NAME = new Map<MemoryFileName, MemoryFileSpec>(
  MEMORY_SPECS.map((spec) => [spec.name, spec]),
);

export class MemoryStore {
  private cache = new Map<
    MemoryFileName,
    { mtimeMs: number; size: number; file: MemoryFile }
  >();

  constructor(private readonly memoryDir: string) {
    mkdirSync(this.memoryDir, { recursive: true });
    this.ensureSeedFiles();
  }

  private ensureSeedFiles(): void {
    for (const spec of MEMORY_SPECS) {
      const full = join(this.memoryDir, spec.name);
      if (!existsSync(full)) {
        writeFileSync(full, spec.seed, "utf8");
      }
    }
  }

  listFiles(): MemoryFile[] {
    return MEMORY_SPECS.map((spec) => this.readFile(spec.name));
  }

  readFile(name: MemoryFileName): MemoryFile {
    const spec = SPEC_BY_NAME.get(name)!;
    const full = join(this.memoryDir, spec.name);
    let st;
    try {
      st = statSync(full);
    } catch {
      mkdirSync(this.memoryDir, { recursive: true });
      writeFileSync(full, spec.seed, "utf8");
      st = statSync(full);
    }
    const cached = this.cache.get(name);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.file;
    }
    const content = readFileSync(full, "utf8");
    const file: MemoryFile = {
      name: spec.name,
      title: spec.title,
      description: spec.description,
      content,
      updatedAt: st.mtime.toISOString(),
    };
    this.cache.set(name, { mtimeMs: st.mtimeMs, size: st.size, file });
    return file;
  }

  writeFile(name: MemoryFileName, content: string): MemoryFile {
    mkdirSync(this.memoryDir, { recursive: true });
    const full = join(this.memoryDir, name);
    const normalized = content.replace(/\r\n/g, "\n");
    const finalContent = normalized.endsWith("\n") ? normalized : `${normalized}\n`;
    writeFileSync(full, finalContent, "utf8");
    const st = statSync(full);
    const spec = SPEC_BY_NAME.get(name)!;
    const file: MemoryFile = {
      name: spec.name,
      title: spec.title,
      description: spec.description,
      content: finalContent,
      updatedAt: st.mtime.toISOString(),
    };
    this.cache.set(name, { mtimeMs: st.mtimeMs, size: st.size, file });
    return file;
  }

  appendLine(name: MemoryFileName, line: string): MemoryFile {
    const current = this.readFile(name).content.trimEnd();
    return this.writeFile(name, `${current}\n${line}\n`);
  }

  /**
   * Builds a compact prompt context snippet from non-empty durable memory files
   * (`AGENTS.md`, `preferences.md`, `personal.md`, `routines.md`, `projects.md`)
   * for the orchestrator.
   */
  buildPromptContext(maxChars = 4500): string {
    const targets: MemoryFileName[] = [
      "AGENTS.md",
      "preferences.md",
      "personal.md",
      "routines.md",
      "projects.md",
    ];
    const sections: string[] = [];
    let used = 0;

    for (const name of targets) {
      const raw = this.readFile(name).content;
      const cleaned = raw
        .replace(/<!--[\s\S]*?-->/g, "")
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .filter((line, idx) => !(idx === 0 && /^#\s+/.test(line.trim())))
        .join("\n")
        .trim();

      if (!cleaned) continue;
      const block = `### ${name}\n${cleaned}`;
      if (used + block.length > maxChars) {
        const remaining = maxChars - used;
        if (remaining > 80) {
          sections.push(`${block.slice(0, remaining - 1)}…`);
        }
        break;
      }
      sections.push(block);
      used += block.length + 2;
    }

    return sections.join("\n\n");
  }
}
