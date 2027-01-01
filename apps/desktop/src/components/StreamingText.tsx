import { memo, useEffect, useRef, useState } from "react";
import { RichText } from "./RichText";

interface StreamingTextProps {
  text: string;
}

const FRAME_PACE_MS = 32;

/**
 * Smoothly paces incoming LLM text chunks via demand-driven requestAnimationFrame
 * throttled to ~30 commits/sec so React & layout stay silky on desktop and mobile.
 */
export const StreamingText = memo(function StreamingText({
  text,
}: StreamingTextProps) {
  const [displayedLen, setDisplayedLen] = useState(0);
  const displayedLenRef = useRef(0);
  const targetRef = useRef(text);
  const rafIdRef = useRef<number | null>(null);

  targetRef.current = text;

  useEffect(() => {
    if (text.length === 0) {
      displayedLenRef.current = 0;
      setDisplayedLen(0);
      return;
    }

    if (text.length < displayedLenRef.current) {
      displayedLenRef.current = text.length;
      setDisplayedLen(text.length);
      return;
    }

    if (typeof document !== "undefined" && document.hidden) {
      displayedLenRef.current = text.length;
      setDisplayedLen(text.length);
      return;
    }

    if (displayedLenRef.current >= text.length || rafIdRef.current !== null) {
      return;
    }

    let lastCommitTs = performance.now() - FRAME_PACE_MS;

    const step = (ts: number) => {
      const target = targetRef.current;
      const cur = displayedLenRef.current;
      const remaining = target.length - cur;

      if (remaining <= 0) {
        rafIdRef.current = null;
        return;
      }

      const elapsed = ts - lastCommitTs;
      if (elapsed < FRAME_PACE_MS) {
        rafIdRef.current = requestAnimationFrame(step);
        return;
      }

      const dt = Math.min(80, Math.max(16, elapsed));
      lastCommitTs = ts;

      // Smooth adaptive speed: gentle cadence for small deltas, smooth catch-up on bursts
      const baseChars = Math.max(2, Math.round((dt / 1000) * 110));
      const adaptiveChars = Math.max(baseChars, Math.ceil(remaining * 0.24));
      let next = Math.min(target.length, cur + adaptiveChars);

      // Snap cleanly to the next whitespace boundary when close so whole words appear cleanly
      if (next < target.length && !/\s/.test(target[next - 1])) {
        const nextSpace = target.indexOf(" ", next);
        if (nextSpace !== -1 && nextSpace - next <= 8) {
          next = nextSpace + 1;
        }
      }

      displayedLenRef.current = next;
      setDisplayedLen(next);

      if (next < targetRef.current.length) {
        rafIdRef.current = requestAnimationFrame(step);
      } else {
        rafIdRef.current = null;
      }
    };

    rafIdRef.current = requestAnimationFrame(step);
  }, [text]);

  useEffect(() => {
    const onVisibility = () => {
      if (!document.hidden && displayedLenRef.current < targetRef.current.length) {
        displayedLenRef.current = targetRef.current.length;
        setDisplayedLen(targetRef.current.length);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  const visible = text.slice(0, displayedLen);
  if (!visible) return null;

  return (
    <div className="stream-shell">
      <RichText text={visible} streaming />
      <span className="stream-cursor-dot" aria-hidden="true" />
    </div>
  );
});
