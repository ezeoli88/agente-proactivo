import { Fragment, memo, useMemo, type ReactNode } from "react";
import {
  parseMarkdownBlocks,
  sanitizeHref,
  splitStreamingChunks,
  type ListBlock,
  type MdBlock,
} from "../lib/markdown";

const URL_RE = /^https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*/;
const TRAILING_PUNCT_RE = /[.,;:!?]+$/;
const ESCAPABLE = new Set("\\`*_{}[]()#+-.!~|<>");

function renderPlainSegment(
  text: string,
  animate: boolean,
  keyPrefix: string,
): ReactNode {
  if (!text) return null;
  if (!animate) return text;
  const tokens = text.match(/\S+\s*|\s+/g);
  if (!tokens) return text;
  const out: ReactNode[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok.trim()) {
      out.push(tok);
    } else {
      out.push(
        <span key={`${keyPrefix}-w${i}`} className="stream-word">
          {tok}
        </span>,
      );
    }
  }
  return out;
}

function findMatchingDelim(
  text: string,
  delim: string,
  from: number,
  wordBoundary = false,
): number {
  let pos = from;
  while (pos < text.length) {
    const idx = text.indexOf(delim, pos);
    if (idx === -1) return -1;
    if (idx > from && text[idx - 1] === "\\") {
      pos = idx + 1;
      continue;
    }
    if (wordBoundary) {
      const after = text[idx + delim.length];
      if (after && /[a-zA-Z0-9]/.test(after)) {
        pos = idx + delim.length;
        continue;
      }
    }
    if (idx > from) return idx;
    pos = idx + delim.length;
  }
  return -1;
}

function renderInline(
  text: string,
  animate: boolean,
  keyPrefix: string,
): ReactNode[] {
  const out: ReactNode[] = [];
  let buf = "";
  let seg = 0;
  let i = 0;

  const flush = () => {
    if (!buf) return;
    const node = renderPlainSegment(buf, animate, `${keyPrefix}-t${seg++}`);
    if (Array.isArray(node)) {
      for (const n of node) out.push(n);
    } else if (node !== null) {
      out.push(node);
    }
    buf = "";
  };

  while (i < text.length) {
    const ch = text[i];

    if (ch === "\n") {
      const hardBreak = buf.endsWith("  ") || buf.endsWith("\\");
      if (hardBreak) {
        buf = buf.endsWith("  ") ? buf.slice(0, -2) : buf.slice(0, -1);
        flush();
        out.push(<br key={`${keyPrefix}-br${seg++}`} />);
      } else {
        buf += " ";
      }
      i++;
      continue;
    }

    if (ch === "\\" && i + 1 < text.length && ESCAPABLE.has(text[i + 1])) {
      buf += text[i + 1];
      i += 2;
      continue;
    }

    if (ch === "`") {
      let ticks = 1;
      while (text[i + ticks] === "`") ticks++;
      const marker = "`".repeat(ticks);
      const end = text.indexOf(marker, i + ticks);
      if (end !== -1) {
        flush();
        let code = text.slice(i + ticks, end);
        if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim()) {
          code = code.slice(1, -1);
        }
        out.push(<code key={`${keyPrefix}-c${seg++}`}>{code}</code>);
        i = end + ticks;
        continue;
      }
    }

    if (ch === "[") {
      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        let depth = 1;
        let p = closeBracket + 2;
        while (p < text.length && depth > 0) {
          if (text[p] === "\\" && p + 1 < text.length) {
            p += 2;
            continue;
          }
          if (text[p] === "(") depth++;
          else if (text[p] === ")") depth--;
          if (depth > 0) p++;
        }
        if (depth === 0) {
          const label = text.slice(i + 1, closeBracket);
          const rawUrl = text.slice(closeBracket + 2, p).trim().split(/\s+/)[0] ?? "";
          const safe = sanitizeHref(rawUrl);
          flush();
          const k = `${keyPrefix}-a${seg++}`;
          if (safe) {
            out.push(
              <a key={k} href={safe} target="_blank" rel="noopener noreferrer">
                {renderInline(label, animate, k)}
              </a>,
            );
          } else {
            out.push(<Fragment key={k}>{renderInline(label, animate, k)}</Fragment>);
          }
          i = p + 1;
          continue;
        }
      }
    }

    if (
      ch === "h" &&
      (text.startsWith("https://", i) || text.startsWith("http://", i)) &&
      (i === 0 || /[\s([\u00ab"']/.test(text[i - 1]))
    ) {
      const m = URL_RE.exec(text.slice(i));
      if (m) {
        let url = m[0];
        const punct = TRAILING_PUNCT_RE.exec(url);
        if (punct) url = url.slice(0, -punct[0].length);
        const safe = sanitizeHref(url);
        if (safe) {
          flush();
          const k = `${keyPrefix}-u${seg++}`;
          out.push(
            <a key={k} href={safe} target="_blank" rel="noopener noreferrer">
              {renderPlainSegment(url, animate, k)}
            </a>,
          );
          i += url.length;
          continue;
        }
      }
    }

    if (
      (ch === "*" && text.startsWith("***", i)) ||
      (ch === "_" && text.startsWith("___", i) && (i === 0 || !/[a-zA-Z0-9]/.test(text[i - 1])))
    ) {
      const delim = text.slice(i, i + 3);
      const end = findMatchingDelim(text, delim, i + 3, ch === "_");
      if (end !== -1) {
        flush();
        const k = `${keyPrefix}-bi${seg++}`;
        out.push(
          <strong key={k}>
            <em>{renderInline(text.slice(i + 3, end), animate, k)}</em>
          </strong>,
        );
        i = end + 3;
        continue;
      }
    }

    if (
      (ch === "*" && text.startsWith("**", i)) ||
      (ch === "_" && text.startsWith("__", i) && (i === 0 || !/[a-zA-Z0-9]/.test(text[i - 1])))
    ) {
      const delim = text.slice(i, i + 2);
      const end = findMatchingDelim(text, delim, i + 2, ch === "_");
      if (end !== -1) {
        flush();
        const k = `${keyPrefix}-b${seg++}`;
        out.push(
          <strong key={k}>{renderInline(text.slice(i + 2, end), animate, k)}</strong>,
        );
        i = end + 2;
        continue;
      }
    }

    if (ch === "~" && text.startsWith("~~", i)) {
      const end = findMatchingDelim(text, "~~", i + 2);
      if (end !== -1) {
        flush();
        const k = `${keyPrefix}-d${seg++}`;
        out.push(
          <del key={k}>{renderInline(text.slice(i + 2, end), animate, k)}</del>,
        );
        i = end + 2;
        continue;
      }
    }

    if (
      (ch === "*" && text[i + 1] !== "*" && text[i + 1] !== " ") ||
      (ch === "_" &&
        text[i + 1] !== "_" &&
        text[i + 1] !== " " &&
        (i === 0 || !/[a-zA-Z0-9]/.test(text[i - 1])))
    ) {
      const end = findMatchingDelim(text, ch, i + 1, ch === "_");
      if (end !== -1 && text[end - 1] !== " ") {
        flush();
        const k = `${keyPrefix}-e${seg++}`;
        out.push(
          <em key={k}>{renderInline(text.slice(i + 1, end), animate, k)}</em>,
        );
        i = end + 1;
        continue;
      }
    }

    buf += ch;
    i++;
  }

  flush();
  return out;
}

function renderListNode(
  block: ListBlock,
  animate: boolean,
  keyPrefix: string,
): ReactNode {
  const Tag = block.ordered ? "ol" : "ul";
  return (
    <Tag key={keyPrefix} start={block.ordered && block.start !== 1 ? block.start : undefined}>
      {block.items.map((item, idx) => {
        const itemKey = `${keyPrefix}-li${idx}`;
        const animThis = animate && idx === block.items.length - 1;
        return (
          <li key={itemKey}>
            {item.checked !== undefined && (
              <input
                type="checkbox"
                checked={item.checked}
                readOnly
                disabled
                style={{ marginRight: 6, verticalAlign: "middle" }}
              />
            )}
            {renderInline(item.text, animThis, itemKey)}
            {item.children?.map((child, cIdx) =>
              renderListNode(child, animThis, `${itemKey}-sub${cIdx}`),
            )}
          </li>
        );
      })}
    </Tag>
  );
}

function renderBlock(block: MdBlock, animate: boolean, keyPrefix: string): ReactNode {
  switch (block.type) {
    case "code":
      return (
        <pre key={keyPrefix}>
          <code className={block.lang ? `language-${block.lang}` : undefined}>
            {block.code}
          </code>
        </pre>
      );
    case "hr":
      return <hr key={keyPrefix} />;
    case "heading": {
      const content = renderInline(block.text, animate, keyPrefix);
      switch (block.level) {
        case 1:
          return <h1 key={keyPrefix}>{content}</h1>;
        case 2:
          return <h2 key={keyPrefix}>{content}</h2>;
        case 3:
          return <h3 key={keyPrefix}>{content}</h3>;
        case 4:
          return <h4 key={keyPrefix}>{content}</h4>;
        case 5:
          return <h5 key={keyPrefix}>{content}</h5>;
        default:
          return <h6 key={keyPrefix}>{content}</h6>;
      }
    }
    case "blockquote": {
      const inner = parseMarkdownBlocks(block.content);
      return (
        <blockquote key={keyPrefix}>
          {inner.map((b, idx) =>
            renderBlock(b, animate && idx === inner.length - 1, `${keyPrefix}-bq${idx}`),
          )}
        </blockquote>
      );
    }
    case "table":
      return (
        <div key={keyPrefix} className="md-table-wrap">
          <table>
            <thead>
              <tr>
                {block.headers.map((h, cIdx) => (
                  <th
                    key={`${keyPrefix}-th${cIdx}`}
                    style={block.aligns[cIdx] ? { textAlign: block.aligns[cIdx] } : undefined}
                  >
                    {renderInline(h, false, `${keyPrefix}-th${cIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rIdx) => {
                const animRow = animate && rIdx === block.rows.length - 1;
                return (
                  <tr key={`${keyPrefix}-tr${rIdx}`}>
                    {block.headers.map((_, cIdx) => (
                      <td
                        key={`${keyPrefix}-td${rIdx}-${cIdx}`}
                        style={
                          block.aligns[cIdx] ? { textAlign: block.aligns[cIdx] } : undefined
                        }
                      >
                        {renderInline(
                          row[cIdx] ?? "",
                          animRow,
                          `${keyPrefix}-td${rIdx}-${cIdx}`,
                        )}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    case "list":
      return renderListNode(block, animate, keyPrefix);
    case "paragraph":
      return <p key={keyPrefix}>{renderInline(block.text, animate, keyPrefix)}</p>;
  }
}

const MemoStaticBlock = memo(function MemoStaticBlock({
  raw,
  blockKey,
}: {
  raw: string;
  blockKey: string;
}) {
  const rendered = useMemo(() => {
    const parsed = parseMarkdownBlocks(raw);
    return parsed.map((b, i) => renderBlock(b, false, `${blockKey}-${i}`));
  }, [raw, blockKey]);
  return <Fragment>{rendered}</Fragment>;
});

/**
 * Fast, safe, zero-dependency CommonMark + GFM Markdown renderer.
 * When `streaming` is true, completed blocks stay memoized (O(1) per tick)
 * while only the trailing active block animates newly revealed words.
 */
export const RichText = memo(function RichText({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  const staticNodes = useMemo(() => {
    if (streaming) return null;
    const blocks = parseMarkdownBlocks(text);
    return blocks.map((b, idx) => renderBlock(b, false, `b${idx}`));
  }, [text, streaming]);

  if (!streaming) {
    return <div className="md-body">{staticNodes}</div>;
  }

  const { stable, active } = splitStreamingChunks(text);
  const activeBlocks = active ? parseMarkdownBlocks(active) : [];

  return (
    <div className="md-body is-streaming">
      {stable.map((chunk, idx) => (
        <MemoStaticBlock key={`sb-${idx}`} raw={chunk} blockKey={`sb-${idx}`} />
      ))}
      {activeBlocks.map((b, idx) =>
        renderBlock(
          b,
          idx === activeBlocks.length - 1,
          `ab-${stable.length}-${idx}`,
        ),
      )}
    </div>
  );
});
