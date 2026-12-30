import {
  cloneElement,
  isValidElement,
  memo,
  type ReactNode,
} from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const REMARK_PLUGINS = [remarkGfm];

const ANIMATABLE_INLINE_TAGS = new Set([
  "strong",
  "em",
  "del",
  "s",
  "u",
  "mark",
  "small",
  "sub",
  "sup",
  "ins",
  "b",
  "i",
]);

/**
 * Wraps string children into deterministically keyed word spans so ONLY newly
 * arriving words play the soft reveal animation while already-rendered words
 * stay mounted and rock-solid — even when later inline Markdown (**bold**,
 * `code`, links) finishes parsing in the same block.
 */
function animateStreamingChildren(children: ReactNode): ReactNode {
  const list = Array.isArray(children)
    ? children
    : children === null || children === undefined
      ? []
      : [children];

  const out: ReactNode[] = [];

  for (let childIdx = 0; childIdx < list.length; childIdx++) {
    const child = list[childIdx];

    if (typeof child === "string") {
      const tokens = child.match(/\S+\s*|\s+/g);
      if (!tokens) {
        out.push(child);
        continue;
      }
      for (let tokIdx = 0; tokIdx < tokens.length; tokIdx++) {
        const tok = tokens[tokIdx];
        if (!tok.trim()) {
          out.push(tok);
        } else {
          out.push(
            <span key={`sw-${childIdx}-${tokIdx}`} className="stream-word">
              {tok}
            </span>,
          );
        }
      }
      continue;
    }

    if (
      isValidElement<{ children?: ReactNode }>(child) &&
      typeof child.type === "string" &&
      ANIMATABLE_INLINE_TAGS.has(child.type) &&
      child.props?.children !== undefined
    ) {
      out.push(
        cloneElement(child, {
          key: child.key ?? `se-${childIdx}`,
          children: animateStreamingChildren(child.props.children),
        }),
      );
      continue;
    }

    out.push(child);
  }

  return out;
}

/**
 * Module-level component maps ensure stable React element identities across
 * renders. Defining `components={{ ... }}` inline inside render would cause
 * React to unmount & remount every <p>, <li>, <table>, etc. on every streaming
 * tick, restarting CSS fade-in animations and making text flicker/vanish.
 */
const STATIC_COMPONENTS: Components = {
  table: ({ node: _node, children, ...props }) => (
    <div className="md-table-wrap">
      <table {...props}>{children}</table>
    </div>
  ),
  a: ({ node: _node, href, children, ...props }) => (
    <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
      {children}
    </a>
  ),
};

const STREAMING_COMPONENTS: Components = {
  table: ({ node: _node, children, ...props }) => (
    <div className="md-table-wrap">
      <table {...props}>{children}</table>
    </div>
  ),
  a: ({ node: _node, href, children, ...props }) => (
    <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
      {animateStreamingChildren(children)}
    </a>
  ),
  p: ({ node: _node, children, ...props }) => (
    <p {...props}>{animateStreamingChildren(children)}</p>
  ),
  li: ({ node: _node, children, ...props }) => (
    <li {...props}>{animateStreamingChildren(children)}</li>
  ),
  h1: ({ node: _node, children, ...props }) => (
    <h1 {...props}>{animateStreamingChildren(children)}</h1>
  ),
  h2: ({ node: _node, children, ...props }) => (
    <h2 {...props}>{animateStreamingChildren(children)}</h2>
  ),
  h3: ({ node: _node, children, ...props }) => (
    <h3 {...props}>{animateStreamingChildren(children)}</h3>
  ),
  h4: ({ node: _node, children, ...props }) => (
    <h4 {...props}>{animateStreamingChildren(children)}</h4>
  ),
  blockquote: ({ node: _node, children, ...props }) => (
    <blockquote {...props}>{animateStreamingChildren(children)}</blockquote>
  ),
  td: ({ node: _node, children, ...props }) => (
    <td {...props}>{animateStreamingChildren(children)}</td>
  ),
};

/**
 * Safely renders full CommonMark + GitHub Flavored Markdown (headings, tables,
 * lists, fenced code blocks, inline code, links, blockquotes, bold/italic).
 * When `streaming` is true, newly revealed words animate in smoothly.
 */
export const RichText = memo(function RichText({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  return (
    <div className={`md-body${streaming ? " is-streaming" : ""}`}>
      <Markdown
        remarkPlugins={REMARK_PLUGINS}
        components={streaming ? STREAMING_COMPONENTS : STATIC_COMPONENTS}
      >
        {text}
      </Markdown>
    </div>
  );
});
