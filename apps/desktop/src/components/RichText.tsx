import { Children, cloneElement, isValidElement, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Wraps string children into word-keyed spans so ONLY newly arriving words play
 * the soft reveal animation while already-rendered words stay rock-solid.
 */
function animateStreamingChildren(children: ReactNode): ReactNode {
  return Children.map(children, (child, childIdx) => {
    if (typeof child === "string") {
      const tokens = child.match(/\S+\s*|\s+/g);
      if (!tokens) return child;
      return tokens.map((tok, tokIdx) => {
        if (!tok.trim()) return tok;
        return (
          <span key={`sw-${childIdx}-${tokIdx}`} className="stream-word">
            {tok}
          </span>
        );
      });
    }
    if (isValidElement<{ children?: ReactNode }>(child) && child.props?.children) {
      // Do not split inside <code> / <pre> blocks to preserve formatting & performance
      if (child.type === "code" || child.type === "pre") {
        return child;
      }
      return cloneElement(child, {
        children: animateStreamingChildren(child.props.children),
      });
    }
    return child;
  });
}

/**
 * Safely renders full CommonMark + GitHub Flavored Markdown (headings, tables,
 * lists, fenced code blocks, inline code, links, blockquotes, bold/italic).
 * When `streaming` is true, newly revealed words animate in smoothly.
 */
export function RichText({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  return (
    <div className={`md-body${streaming ? " is-streaming" : ""}`}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          table: ({ children, ...props }) => (
            <div className="md-table-wrap">
              <table {...props}>{children}</table>
            </div>
          ),
          a: ({ href, children, ...props }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              {...props}
            >
              {streaming ? animateStreamingChildren(children) : children}
            </a>
          ),
          ...(streaming
            ? {
                p: ({ children, ...props }) => (
                  <p {...props}>{animateStreamingChildren(children)}</p>
                ),
                li: ({ children, ...props }) => (
                  <li {...props}>{animateStreamingChildren(children)}</li>
                ),
                h1: ({ children, ...props }) => (
                  <h1 {...props}>{animateStreamingChildren(children)}</h1>
                ),
                h2: ({ children, ...props }) => (
                  <h2 {...props}>{animateStreamingChildren(children)}</h2>
                ),
                h3: ({ children, ...props }) => (
                  <h3 {...props}>{animateStreamingChildren(children)}</h3>
                ),
                h4: ({ children, ...props }) => (
                  <h4 {...props}>{animateStreamingChildren(children)}</h4>
                ),
                blockquote: ({ children, ...props }) => (
                  <blockquote {...props}>
                    {animateStreamingChildren(children)}
                  </blockquote>
                ),
                td: ({ children, ...props }) => (
                  <td {...props}>{animateStreamingChildren(children)}</td>
                ),
              }
            : {}),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
