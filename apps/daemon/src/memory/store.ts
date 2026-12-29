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

export class MemoryStore {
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
    this.ensureSeedFiles();
    return MEMORY_SPECS.map((spec) => this.readFile(spec.name));
  }

  readFile(name: MemoryFileName): MemoryFile {
    const spec = MEMORY_SPECS.find((s) => s.name === name)!;
    const full = join(this.memoryDir, spec.name);
    if (!existsSync(full)) {
      writeFileSync(full, spec.seed, "utf8");
    }
    const content = readFileSync(full, "utf8");
    const updatedAt = statSync(full).mtime.toISOString();
    return {
      name: spec.name,
      title: spec.title,
      description: spec.description,
      content,
      updatedAt,
    };
  }

  writeFile(name: MemoryFileName, content: string): MemoryFile {
    mkdirSync(this.memoryDir, { recursive: true });
    const full = join(this.memoryDir, name);
    const normalized = content.replace(/\r\n/g, "\n");
    writeFileSync(full, normalized.endsWith("\n") ? normalized : `${normalized}\n`, "utf8");
    return this.readFile(name);
  }

  appendLine(name: MemoryFileName, line: string): MemoryFile {
    const current = this.readFile(name).content.trimEnd();
    return this.writeFile(name, `${current}\n${line}\n`);
  }

  /**
   * Builds a compact prompt context snippet from non-empty durable memory files
   * (`AGENTS.md`, `preferences.md`, `projects.md`) for the orchestrator.
   */
  buildPromptContext(maxChars = 3000): string {
    const targets: MemoryFileName[] = ["AGENTS.md", "preferences.md", "projects.md"];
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
