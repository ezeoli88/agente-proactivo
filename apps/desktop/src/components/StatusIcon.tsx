import { memo } from "react";
import type { ThreadStatus } from "@agente-proactivo/shared";

export const StatusIcon = memo(function StatusIcon({
  status,
}: {
  status: ThreadStatus | "idle" | "running" | "done" | "error";
}) {
  if (status === "idle") {
    return (
      <span
        style={{
          width: 9,
          height: 9,
          borderRadius: 999,
          border: "1.5px solid var(--ink-3)",
          display: "inline-block",
          flexShrink: 0,
        }}
        aria-label="Listo para iniciar"
      />
    );
  }
  if (status === "running") {
    return <span className="spin-arc" aria-label="En curso" />;
  }
  if (status === "approval") {
    return (
      <span
        style={{
          width: 8,
          height: 8,
          borderRadius: 999,
          background: "var(--sig-warn)",
          display: "inline-block",
          flexShrink: 0,
        }}
        aria-label="Requiere permiso"
      />
    );
  }
  if (status === "error") {
    return (
      <span
        style={{
          width: 8,
          height: 8,
          borderRadius: 999,
          background: "var(--sig-err)",
          display: "inline-block",
          flexShrink: 0,
        }}
        aria-label="Error"
      />
    );
  }
  if (status === "cancelled") {
    return (
      <span
        style={{
          width: 8,
          height: 8,
          borderRadius: 2,
          background: "var(--ink-3)",
          display: "inline-block",
          flexShrink: 0,
        }}
        aria-label="Cancelado"
      />
    );
  }
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="var(--sig-ok)"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0 }}
      aria-label="Completado"
    >
      <circle cx="12" cy="12" r="9" opacity="0.3" />
      <polyline points="8.5 12.5 11 15 15.8 9.5" />
    </svg>
  );
});
