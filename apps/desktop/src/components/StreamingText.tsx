import { useEffect, useRef, useState } from "react";
import { RichText } from "./RichText";

interface StreamingTextProps {
  text: string;
}

/**
 * Smoothly paces incoming LLM text chunks via requestAnimationFrame and renders
 * live Markdown with soft word-level fade-in and a subtle breathing cursor.
 */
export function StreamingText({ text }: StreamingTextProps) {
  const [displayedLen, setDisplayedLen] = useState(0);
  const targetRef = useRef(text);
  targetRef.current = text;

  useEffect(() => {
    if (text.length === 0) {
      setDisplayedLen(0);
      return;
    }
    if (text.length < displayedLen) {
      setDisplayedLen(text.length);
    }
  }, [text, displayedLen]);

  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    const step = (ts: number) => {
      const dt = Math.min(48, Math.max(8, ts - lastTs));
      lastTs = ts;

      setDisplayedLen((cur) => {
        const target = targetRef.current;
        const remaining = target.length - cur;
        if (remaining <= 0) return target.length;

        // Smooth adaptive speed: gentle cadence for small deltas, smooth catch-up on bursts
        const baseChars = Math.max(1, Math.round((dt / 1000) * 95));
        const adaptiveChars = Math.max(baseChars, Math.ceil(remaining * 0.18));
        let next = Math.min(target.length, cur + adaptiveChars);

        // Snap cleanly to the next whitespace boundary when close so whole words appear cleanly
        if (next < target.length && !/\s/.test(target[next - 1])) {
          const nextSpace = target.indexOf(" ", next);
          if (nextSpace !== -1 && nextSpace - next <= 7) {
            next = nextSpace + 1;
          }
        }
        return next;
      });

      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const visible = text.slice(0, displayedLen);
  if (!visible) return null;

  return (
    <div className="stream-shell">
      <RichText text={visible} streaming />
      <span className="stream-cursor-dot" aria-hidden="true" />
    </div>
  );
}
