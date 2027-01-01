export type TextAlign = "left" | "center" | "right" | undefined;

export interface CodeBlock {
  type: "code";
  lang: string;
  code: string;
  raw: string;
}

export interface HeadingBlock {
  type: "heading";
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  raw: string;
}

export interface HrBlock {
  type: "hr";
  raw: string;
}

export interface BlockquoteBlock {
  type: "blockquote";
  content: string;
  raw: string;
}

export interface TableBlock {
  type: "table";
  headers: string[];
  aligns: TextAlign[];
  rows: string[][];
  raw: string;
}

export interface ListItemNode {
  text: string;
  checked?: boolean;
  children?: ListBlock[];
}

export interface ListBlock {
  type: "list";
  ordered: boolean;
  start: number;
  items: ListItemNode[];
  raw: string;
}

export interface ParagraphBlock {
  type: "paragraph";
  text: string;
  raw: string;
}

export type MdBlock =
  | CodeBlock
  | HeadingBlock
  | HrBlock
  | BlockquoteBlock
  | TableBlock
  | ListBlock
  | ParagraphBlock;

const SAFE_URL_RE = /^(?:https?:\/\/|mailto:|\/(?!\/)|\.\/|\.\.\/|#)/i;
const HR_RE = /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
export const FENCE_RE = /^(\s*)(`{3,}|~{3,})([^\n]*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const UL_ITEM_RE = /^(\s*)[-*+]\s+(.*)$/;
const OL_ITEM_RE = /^(\s*)(\d+)\.\s+(.*)$/;
const TASK_RE = /^\[([ xX])\]\s+(.*)$/;

export function sanitizeHref(raw: string): string | null {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!cleaned) return null;
  return SAFE_URL_RE.test(cleaned) ? cleaned : null;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "\\" && trimmed[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAligns(line: string): TextAlign[] {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return undefined;
  });
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx];
  if (!line.trim()) return true;
  if (FENCE_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (UL_ITEM_RE.test(line) || OL_ITEM_RE.test(line)) return true;
  if (
    idx + 1 < lines.length &&
    line.includes("|") &&
    TABLE_SEP_RE.test(lines[idx + 1])
  ) {
    return true;
  }
  return false;
}

function parseList(
  lines: string[],
  startIdx: number,
  baseIndent: number,
  ordered: boolean,
): { block: ListBlock; nextIdx: number } {
  const items: ListItemNode[] = [];
  let startNum = 1;
  let i = startIdx;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      let peek = i + 1;
      while (peek < lines.length && !lines[peek].trim()) peek++;
      if (peek >= lines.length) {
        i = peek;
        break;
      }
      const nextLine = lines[peek];
      const nextMatch = ordered
        ? OL_ITEM_RE.exec(nextLine)
        : UL_ITEM_RE.exec(nextLine);
      if (nextMatch && nextMatch[1].length === baseIndent) {
        i = peek;
        continue;
      }
      break;
    }

    const ulMatch = UL_ITEM_RE.exec(line);
    const olMatch = OL_ITEM_RE.exec(line);
    const match = ordered ? olMatch : ulMatch;

    if (match && match[1].length === baseIndent) {
      if (ordered && items.length === 0 && olMatch) {
        startNum = Number.parseInt(olMatch[2], 10) || 1;
      }
      let content = ordered ? olMatch![3] : ulMatch![2];
      let checked: boolean | undefined;
      if (!ordered) {
        const task = TASK_RE.exec(content);
        if (task) {
          checked = task[1].toLowerCase() === "x";
          content = task[2];
        }
      }
      const item: ListItemNode = { text: content, checked };
      items.push(item);
      i++;

      while (i < lines.length) {
        const sub = lines[i];
        if (!sub.trim()) break;
        const subUl = UL_ITEM_RE.exec(sub);
        const subOl = OL_ITEM_RE.exec(sub);
        const subIndent = sub.match(/^(\s*)/)![1].length;

        if ((subUl && subUl[1].length > baseIndent) || (subOl && subOl[1].length > baseIndent)) {
          const childOrdered = Boolean(subOl);
          const childIndent = (subOl ? subOl[1] : subUl![1]).length;
          const nested = parseList(lines, i, childIndent, childOrdered);
          if (!item.children) item.children = [];
          item.children.push(nested.block);
          i = nested.nextIdx;
          continue;
        }
        if (
          (subUl && subUl[1].length <= baseIndent) ||
          (subOl && subOl[1].length <= baseIndent)
        ) {
          break;
        }
        if (subIndent > baseIndent && !FENCE_RE.test(sub) && !HEADING_RE.test(sub)) {
          item.text += "\n" + sub.trim();
          i++;
          continue;
        }
        break;
      }
      continue;
    }

    break;
  }

  return {
    block: {
      type: "list",
      ordered,
      start: startNum,
      items,
      raw: lines.slice(startIdx, i).join("\n"),
    },
    nextIdx: i,
  };
}

export function parseMarkdownBlocks(src: string): MdBlock[] {
  const normalized = src.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const marker = fence[2];
      const fenceChar = marker[0];
      const fenceLen = marker.length;
      const lang = fence[3].trim().split(/\s+/)[0] ?? "";
      const start = i;
      i++;
      const codeLines: string[] = [];
      const closeRe = new RegExp(`^\\s*${fenceChar === "`" ? "`" : "~"}{${fenceLen},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({
        type: "code",
        lang,
        code: codeLines.join("\n"),
        raw: lines.slice(start, i).join("\n"),
      });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        text: heading[2],
        raw: line,
      });
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: "hr", raw: line });
      i++;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const start = i;
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push({
        type: "blockquote",
        content: quoteLines.join("\n"),
        raw: lines.slice(start, i).join("\n"),
      });
      continue;
    }

    if (
      i + 1 < lines.length &&
      line.includes("|") &&
      TABLE_SEP_RE.test(lines[i + 1])
    ) {
      const start = i;
      const headers = splitTableRow(line);
      const aligns = parseTableAligns(lines[i + 1]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({
        type: "table",
        headers,
        aligns,
        rows,
        raw: lines.slice(start, i).join("\n"),
      });
      continue;
    }

    const ulMatch = UL_ITEM_RE.exec(line);
    if (ulMatch) {
      const { block, nextIdx } = parseList(lines, i, ulMatch[1].length, false);
      blocks.push(block);
      i = nextIdx;
      continue;
    }
    const olMatch = OL_ITEM_RE.exec(line);
    if (olMatch) {
      const { block, nextIdx } = parseList(lines, i, olMatch[1].length, true);
      blocks.push(block);
      i = nextIdx;
      continue;
    }

    const start = i;
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push({
      type: "paragraph",
      text: paraLines.join("\n"),
      raw: lines.slice(start, i).join("\n"),
    });
  }

  return blocks;
}

export function splitStreamingChunks(text: string): { stable: string[]; active: string } {
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const stable: string[] = [];
  let buf: string[] = [];
  let inFence: { char: string; len: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inFence) {
      const f = FENCE_RE.exec(line);
      if (f) {
        inFence = { char: f[2][0], len: f[2].length };
        buf.push(line);
        continue;
      }
      if (!line.trim()) {
        if (buf.length > 0) {
          stable.push(buf.join("\n"));
          buf = [];
        }
        continue;
      }
      buf.push(line);
    } else {
      buf.push(line);
      const closeRe = new RegExp(
        `^\\s*${inFence.char === "`" ? "`" : "~"}{${inFence.len},}\\s*$`,
      );
      if (closeRe.test(line)) {
        inFence = null;
      }
    }
  }

  const active = buf.join("\n");
  if (!active && stable.length > 0) {
    return { stable: stable.slice(0, -1), active: stable[stable.length - 1] };
  }
  return { stable, active };
}
