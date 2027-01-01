import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  DecisionCard,
  DecisionCardBrand,
  UiCalendarCard,
  UiCard,
  UiGmailCard,
  UiMetricsCard,
  UiSearchCard,
  UiWidgetCard,
} from "@agente-proactivo/shared";
import { RichText } from "./RichText";

/* ==================== BRAND & DOMAIN SVG LOGOS ==================== */

export function GmailLogo({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <path
        d="M3 7.4V18a2 2 0 0 0 2 2h2V10.7L3 7.4Z"
        fill="#4285F4"
      />
      <path
        d="M21 7.4V18a2 2 0 0 1-2 2h-2V10.7L21 7.4Z"
        fill="#34A853"
      />
      <path
        d="M17 10.7V5.6l2.4-1.8A1.5 1.5 0 0 1 21.8 5v2.4L17 10.7Z"
        fill="#FBBC04"
      />
      <path
        d="M7 10.7V5.6L12 9.4l5-3.8v5.1l-5 3.8-5-3.8Z"
        fill="#EA4335"
      />
      <path
        d="M2.2 5A1.5 1.5 0 0 1 4.6 3.8L7 5.6v5.1L2.2 7.4V5Z"
        fill="#C5221F"
      />
    </svg>
  );
}

export function GoogleCalendarLogo({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <rect x="3" y="3" width="18" height="18" rx="3.5" fill="#FFFFFF" />
      <path
        d="M6.5 3h11A3.5 3.5 0 0 1 21 6.5V8H3V6.5A3.5 3.5 0 0 1 6.5 3Z"
        fill="#4285F4"
      />
      <path d="M17 3h.5A3.5 3.5 0 0 1 21 6.5V8h-4V3Z" fill="#1967D2" />
      <path d="M3 16h4v5h-.5A3.5 3.5 0 0 1 3 17.5V16Z" fill="#34A853" />
      <path d="M7 17.5h10V21H7v-3.5Z" fill="#FBBC04" />
      <path d="M17 17.5h4l-4 3.5v-3.5Z" fill="#EA4335" />
      <path d="M17 8h4v9.5h-4V8Z" fill="#FBBC04" opacity="0.22" />
      <rect
        x="3"
        y="3"
        width="18"
        height="18"
        rx="3.5"
        stroke="rgba(0,0,0,0.08)"
        strokeWidth="0.7"
      />
      <text
        x="12"
        y="15.3"
        textAnchor="middle"
        fill="#1A73E8"
        fontSize="8.2"
        fontWeight="700"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        31
      </text>
    </svg>
  );
}

function SearchBrandIcon({
  source,
  size = 16,
}: {
  source?: string;
  size?: number;
}) {
  const isMeli = /mercado\s*libre/i.test(source ?? "");
  if (isMeli) {
    return (
      <span className="rich-brand-dot is-meli" title="Mercado Libre">
        <svg
          width={size - 3}
          height={size - 3}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
          <line x1="3" y1="6" x2="21" y2="6" />
          <path d="M16 10a4 4 0 0 1-8 0" />
        </svg>
      </span>
    );
  }
  return (
    <span className="rich-brand-dot">
      <svg
        width={size - 3}
        height={size - 3}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="11" cy="11" r="7" />
        <line x1="21" y1="21" x2="16.65" y2="16.65" />
      </svg>
    </span>
  );
}

function McpLogo({ size = 16 }: { size?: number }) {
  return (
    <span className="rich-brand-dot">
      <svg
        width={size - 3}
        height={size - 3}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 2L2 7l10 5 10-5-10-5z" />
        <path d="M2 17l10 5 10-5" />
        <path d="M2 12l10 5 10-5" />
      </svg>
    </span>
  );
}

function SparkIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.5l-1.9-5.4L5 10.2l5.1-1.9L12 3z" />
    </svg>
  );
}

function MetricsDomainIcon({ icon }: { icon?: UiMetricsCard["icon"] }) {
  if (icon === "gmail") return <GmailLogo size={17} />;
  if (icon === "calendar") return <GoogleCalendarLogo size={17} />;
  if (icon === "health") {
    return (
      <span className="rich-brand-dot is-ok">
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
        </svg>
      </span>
    );
  }
  if (icon === "finance") {
    return (
      <span className="rich-brand-dot is-warn">
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <line x1="12" y1="1" x2="12" y2="23" />
          <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
        </svg>
      </span>
    );
  }
  return (
    <span className="rich-brand-dot">
      <SparkIcon size={13} />
    </span>
  );
}

/* ==================== DATE FORMATTING HELPERS ==================== */

const MONTHS_ES = [
  "ENE",
  "FEB",
  "MAR",
  "ABR",
  "MAY",
  "JUN",
  "JUL",
  "AGO",
  "SEP",
  "OCT",
  "NOV",
  "DIC",
];

const WEEKDAYS_ES = ["DOM", "LUN", "MAR", "MIÉ", "JUE", "VIE", "SÁB"];

function parseCalendarDateParts(start: string, end?: string, allDay?: boolean) {
  const sDate = new Date(start);
  if (Number.isNaN(sDate.getTime())) {
    return {
      month: "CAL",
      day: "—",
      weekday: "",
      timeRange: end ? `${start} – ${end}` : start,
    };
  }
  const month = MONTHS_ES[sDate.getMonth()] ?? "CAL";
  const day = String(sDate.getDate()).padStart(2, "0");
  const weekday = WEEKDAYS_ES[sDate.getDay()] ?? "";

  if (allDay || /^\d{4}-\d{2}-\d{2}$/.test(start.trim())) {
    return { month, day, weekday, timeRange: "Todo el día" };
  }

  const fmtTime = (d: Date) =>
    d.toLocaleTimeString("es-AR", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });

  const eDate = end ? new Date(end) : null;
  const timeRange =
    eDate && !Number.isNaN(eDate.getTime())
      ? `${fmtTime(sDate)} – ${fmtTime(eDate)}`
      : fmtTime(sDate);

  return { month, day, weekday, timeRange };
}

/* ==================== GMAIL CARD ==================== */

const GMAIL_STATUS_LABELS: Record<
  NonNullable<UiGmailCard["status"]>,
  { label: string; cls: string }
> = {
  draft: { label: "Borrador", cls: "is-warn" },
  pending: { label: "Pendiente", cls: "is-warn" },
  sent: { label: "Enviado", cls: "is-ok" },
  inbox: { label: "Recibido", cls: "" },
  summary: { label: "Resumen", cls: "" },
};

export const GmailCardView = memo(function GmailCardView({ card }: { card: UiGmailCard }) {
  const [expanded, setExpanded] = useState(false);
  const statusInfo = card.status ? GMAIL_STATUS_LABELS[card.status] : null;
  const body = card.body?.trim() ?? "";
  const isLong = body.length > 220;

  return (
    <div className="rich-card rich-card-gmail">
      <div className="rich-card-head">
        <div className="rich-card-brand">
          <GmailLogo size={18} />
          <span className="rich-card-brand-name">Gmail</span>
        </div>
        <div className="rich-card-head-right">
          {card.date && <span className="mono rich-card-muted">{card.date}</span>}
          {statusInfo && (
            <span className={`rich-status-pill mono ${statusInfo.cls}`}>
              {statusInfo.label}
            </span>
          )}
        </div>
      </div>

      <div className="rich-gmail-meta">
        {card.from && (
          <div className="rich-meta-row">
            <span className="rich-meta-key">De</span>
            <span className="rich-meta-val">{card.from}</span>
          </div>
        )}
        {card.to && (
          <div className="rich-meta-row">
            <span className="rich-meta-key">Para</span>
            <span className="rich-meta-val mono">{card.to}</span>
          </div>
        )}
        <div className="rich-gmail-subject">{card.subject}</div>
      </div>

      {body && (
        <div className="rich-gmail-body">
          <div className={expanded ? undefined : "rich-clamp-4"}>{body}</div>
          {isLong && (
            <button
              type="button"
              className="btn-ghost rich-inline-toggle"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? "Ver menos" : "Ver correo completo"}
            </button>
          )}
        </div>
      )}

      {card.url && (
        <div className="rich-card-footer">
          <a
            href={card.url}
            target="_blank"
            rel="noopener noreferrer"
            className="rich-ext-link"
          >
            Abrir en Gmail ↗
          </a>
        </div>
      )}
    </div>
  );
});

/* ==================== GOOGLE CALENDAR CARD ==================== */

const CAL_STATUS_LABELS: Record<
  NonNullable<UiCalendarCard["status"]>,
  { label: string; cls: string }
> = {
  upcoming: { label: "Próximo", cls: "" },
  pending: { label: "Por confirmar", cls: "is-warn" },
  created: { label: "Agendado", cls: "is-ok" },
  updated: { label: "Actualizado", cls: "is-ok" },
  deleted: { label: "Eliminado", cls: "is-err" },
};

export const CalendarCardView = memo(function CalendarCardView({ card }: { card: UiCalendarCard }) {
  const parts = parseCalendarDateParts(card.start, card.end, card.allDay);
  const statusInfo = card.status ? CAL_STATUS_LABELS[card.status] : null;

  return (
    <div className="rich-card rich-card-calendar">
      <div className="rich-card-head">
        <div className="rich-card-brand">
          <GoogleCalendarLogo size={18} />
          <span className="rich-card-brand-name">Google Calendar</span>
          {card.calendarName && (
            <span className="rich-card-muted">· {card.calendarName}</span>
          )}
        </div>
        {statusInfo && (
          <span className={`rich-status-pill mono ${statusInfo.cls}`}>
            {statusInfo.label}
          </span>
        )}
      </div>

      <div className="rich-cal-body">
        <div className="rich-cal-tile" aria-hidden="true">
          <div className="rich-cal-tile-month">{parts.month}</div>
          <div className="rich-cal-tile-day">{parts.day}</div>
          {parts.weekday && (
            <div className="rich-cal-tile-wk">{parts.weekday}</div>
          )}
        </div>

        <div className="rich-cal-details">
          <div className="rich-cal-title">{card.title}</div>
          <div className="rich-cal-time mono">{parts.timeRange}</div>

          {card.location && (
            <div className="rich-cal-row">
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ flexShrink: 0, opacity: 0.7 }}
              >
                <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                <circle cx="12" cy="10" r="3" />
              </svg>
              <span>{card.location}</span>
            </div>
          )}

          {card.attendees && card.attendees.length > 0 && (
            <div className="rich-cal-attendees">
              {card.attendees.slice(0, 4).map((att) => (
                <span key={att} className="domain-pill mono">
                  {att}
                </span>
              ))}
              {card.attendees.length > 4 && (
                <span className="domain-pill mono">
                  +{card.attendees.length - 4}
                </span>
              )}
            </div>
          )}

          {card.notes && <div className="rich-cal-notes">{card.notes}</div>}

          {card.meetLink && (
            <div style={{ marginTop: 4 }}>
              <a
                href={card.meetLink}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-outline rich-meet-btn"
              >
                Unirse a Google Meet ↗
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

/* ==================== SEARCH / PRODUCTS CARD ==================== */

export const SearchCardView = memo(function SearchCardView({ card }: { card: UiSearchCard }) {
  const [brokenImgs, setBrokenImgs] = useState<Record<number, boolean>>({});
  const sourceLabel = card.source || card.items[0]?.source;

  return (
    <div className="rich-card rich-card-search">
      <div className="rich-card-head">
        <div className="rich-card-brand">
          <SearchBrandIcon source={sourceLabel} />
          <span className="rich-card-brand-name">
            {card.title || sourceLabel || "Resultados de búsqueda"}
          </span>
        </div>
        <span className="mono rich-card-muted">
          {card.items.length}{" "}
          {card.items.length === 1 ? "resultado" : "resultados"}
        </span>
      </div>

      <div
        className={`rich-search-grid${card.items.length === 1 ? " is-single" : ""}`}
      >
        {card.items.map((item, idx) => {
          const showImg = Boolean(item.image && !brokenImgs[idx]);
          return (
            <div key={`${item.title}-${idx}`} className="rich-search-item">
              {showImg && (
                <div className="rich-search-thumb">
                  <img
                    src={item.image}
                    alt={item.title}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setBrokenImgs((prev) => ({ ...prev, [idx]: true }))
                    }
                  />
                </div>
              )}

              <div className="rich-search-info">
                <div className="rich-search-top">
                  {item.badge && (
                    <span className="rich-item-badge">{item.badge}</span>
                  )}
                  {item.source && item.source !== card.source && (
                    <span className="mono rich-card-muted">{item.source}</span>
                  )}
                </div>

                <div className="rich-search-title">{item.title}</div>

                {item.price && (
                  <div className="rich-search-price-row">
                    <span className="rich-search-price mono">{item.price}</span>
                    {item.originalPrice && (
                      <span className="rich-search-oldprice mono">
                        {item.originalPrice}
                      </span>
                    )}
                  </div>
                )}

                {item.subtitle && (
                  <div className="rich-search-sub">{item.subtitle}</div>
                )}

                {item.url && (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rich-ext-link"
                    style={{ marginTop: "auto", paddingTop: 4 }}
                  >
                    Abrir enlace ↗
                  </a>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});

/* ==================== METRICS / KPI CARD ==================== */

export const MetricsCardView = memo(function MetricsCardView({ card }: { card: UiMetricsCard }) {
  return (
    <div className="rich-card rich-card-metrics">
      <div className="rich-card-head">
        <div className="rich-card-brand">
          <MetricsDomainIcon icon={card.icon} />
          <div style={{ minWidth: 0 }}>
            <div className="rich-card-brand-name">{card.title}</div>
            {card.subtitle && (
              <div className="rich-card-muted" style={{ fontSize: 11.5 }}>
                {card.subtitle}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="rich-metrics-grid">
        {card.metrics.map((m, idx) => (
          <div key={`${m.label}-${idx}`} className="rich-metric-tile">
            <div className="rich-metric-label">{m.label}</div>
            <div className="rich-metric-value mono">{m.value}</div>
            {m.delta && (
              <div
                className={`rich-metric-delta mono${
                  m.tone ? ` is-${m.tone}` : ""
                }`}
              >
                {m.delta}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
});

/* ==================== SANDBOXED ON-THE-FLY WIDGET ==================== */

function buildWidgetSrcDoc(
  widgetId: string,
  html: string,
  isDark: boolean,
): string {
  const themeVars = isDark
    ? `
      --bg-canvas: #111113;
      --bg-elevated: #1c1c21;
      --bg-soft: #232329;
      --hairline: rgba(255, 255, 255, 0.09);
      --hairline-strong: rgba(255, 255, 255, 0.16);
      --ink-1: #f4f4f5;
      --ink-2: #b4b4c0;
      --ink-3: #7e7e8c;
      --btn-primary-bg: #f4f4f5;
      --btn-primary-ink: #111113;
      --sig-ok: #4ade80;
      --sig-warn: #fbbf24;
      --sig-err: #f87171;
      color-scheme: dark;
    `
    : `
      --bg-canvas: #ffffff;
      --bg-elevated: #ffffff;
      --bg-soft: #f5f4f1;
      --hairline: rgba(24, 24, 27, 0.085);
      --hairline-strong: rgba(24, 24, 27, 0.14);
      --ink-1: #18181b;
      --ink-2: #52525b;
      --ink-3: #8c8c96;
      --btn-primary-bg: #18181b;
      --btn-primary-ink: #ffffff;
      --sig-ok: #16803c;
      --sig-warn: #c27803;
      --sig-err: #dc2626;
      color-scheme: light;
    `;

  const serializedId = JSON.stringify(widgetId);
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  :root {
    ${themeVars}
    --font-sans: "Segoe UI Variable Text", "Segoe UI", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
    --font-mono: "Cascadia Code", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    color: var(--ink-1);
    font-family: var(--font-sans);
    font-size: 13.5px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
    overflow-x: hidden;
  }
  #widget-root {
    padding: 12px 14px;
    width: 100%;
  }
  button, input, select {
    font-family: inherit;
    color: var(--ink-1);
  }
  a { color: var(--ink-1); }
</style>
</head>
<body>
<div id="widget-root">${html}</div>
<script>
(function () {
  var id = ${serializedId};
  var root = document.getElementById("widget-root");
  function postHeight() {
    var h = Math.ceil(Math.max(root ? root.scrollHeight : 0, document.body ? document.body.scrollHeight : 0));
    if (h > 0) {
      window.parent.postMessage({ type: "agente-widget-resize", id: id, height: h }, "*");
    }
  }
  if (typeof ResizeObserver !== "undefined" && root) {
    new ResizeObserver(postHeight).observe(root);
  }
  window.addEventListener("load", postHeight);
  setTimeout(postHeight, 60);
  setTimeout(postHeight, 300);
})();
</script>
</body>
</html>`;
}

export const WidgetSandboxCard = memo(function WidgetSandboxCard({
  card,
  resolvedDark,
}: {
  card: UiWidgetCard;
  resolvedDark: boolean;
}) {
  const widgetId = useId();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [inView, setInView] = useState(() => typeof IntersectionObserver === "undefined");
  const [frameHeight, setFrameHeight] = useState(() =>
    Math.max(100, Math.min(640, card.height ?? 220)),
  );

  useEffect(() => {
    if (inView || !hostRef.current || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    io.observe(hostRef.current);
    return () => io.disconnect();
  }, [inView]);

  const srcDoc = useMemo(
    () => (inView && !collapsed ? buildWidgetSrcDoc(widgetId, card.html, resolvedDark) : ""),
    [inView, collapsed, widgetId, card.html, resolvedDark],
  );

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return;
      const data = ev.data as {
        type?: string;
        id?: string;
        height?: number;
      } | null;
      if (
        !data ||
        data.type !== "agente-widget-resize" ||
        data.id !== widgetId ||
        typeof data.height !== "number"
      ) {
        return;
      }
      const next = Math.max(84, Math.min(680, Math.ceil(data.height) + 4));
      setFrameHeight(next);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [widgetId]);

  return (
    <div ref={hostRef} className="rich-card rich-card-widget">
      <div className="rich-card-head">
        <div className="rich-card-brand">
          <span className="rich-brand-dot">
            <SparkIcon size={13} />
          </span>
          <span className="rich-card-brand-name">
            {card.title || "Widget interactivo"}
          </span>
        </div>
        <div className="rich-card-head-right">
          <span className="rich-status-pill mono">Widget</span>
          <button
            type="button"
            className="btn-ghost mono"
            style={{ fontSize: 11, padding: "2px 6px" }}
            onClick={() => setCollapsed((v) => !v)}
          >
            {collapsed ? "Mostrar" : "Ocultar"}
          </button>
        </div>
      </div>

      {!collapsed && inView && (
        <iframe
          ref={iframeRef}
          title={card.title || "Widget interactivo"}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={srcDoc}
          className="rich-widget-frame"
          style={{ height: frameHeight }}
        />
      )}
      {!collapsed && !inView && (
        <div style={{ height: frameHeight }} aria-hidden="true" />
      )}
    </div>
  );
});

/* ==================== UNIFIED RICH CARD LIST ==================== */

export const RichCardList = memo(function RichCardList({
  cards,
  resolvedDark,
}: {
  cards: UiCard[];
  resolvedDark: boolean;
}) {
  if (cards.length === 0) return null;
  return (
    <div className="rich-cards-stack">
      {cards.map((card, idx) => {
        if (card.type === "gmail") {
          return <GmailCardView key={`gmail-${idx}`} card={card} />;
        }
        if (card.type === "calendar") {
          return <CalendarCardView key={`cal-${idx}`} card={card} />;
        }
        if (card.type === "search") {
          return <SearchCardView key={`search-${idx}`} card={card} />;
        }
        if (card.type === "metrics") {
          return <MetricsCardView key={`metrics-${idx}`} card={card} />;
        }
        return (
          <WidgetSandboxCard
            key={`widget-${idx}`}
            card={card}
            resolvedDark={resolvedDark}
          />
        );
      })}
    </div>
  );
});

/* ==================== BRANDED DECISION / APPROVAL CARD ==================== */

export function inferDecisionBrand(card: DecisionCard): DecisionCardBrand | undefined {
  if (card.brand) return card.brand;
  const t = card.threadTitle.toLowerCase();
  const kind = String(card.payload?.actionKind ?? "").toLowerCase();
  if (kind.startsWith("gmail") || t.includes("gmail") || t.includes("correo")) {
    return "gmail";
  }
  if (
    kind.startsWith("gcalendar") ||
    t.includes("calendar") ||
    t.includes("evento")
  ) {
    return "calendar";
  }
  if (kind === "mcp_call" || t.startsWith("mcp")) {
    return "mcp";
  }
  return undefined;
}

export const BrandedDecisionCard = memo(function BrandedDecisionCard({
  card,
  messageId,
  hasLinkedThread,
  onOpenThread,
  onTrigger,
  onReject,
}: {
  card: DecisionCard;
  messageId: string;
  hasLinkedThread: boolean;
  onOpenThread?: () => void;
  onTrigger: () => void;
  onReject: () => void;
}) {
  const brand = inferDecisionBrand(card);
  const payload = card.payload ?? {};

  const gmailFrom = typeof payload.from === "string" ? payload.from.trim() : "";
  const gmailTo = typeof payload.to === "string" ? payload.to.trim() : "";
  const gmailSubject =
    typeof payload.subject === "string" ? payload.subject.trim() : "";
  const gmailBody = typeof payload.body === "string" ? payload.body.trim() : "";
  const gmailReason =
    typeof payload.reason === "string" ? payload.reason.trim() : "";
  const hasGmailPreview =
    brand === "gmail" &&
    Boolean(gmailFrom || gmailTo || gmailSubject || gmailBody);

  const calTitle =
    (typeof payload.title === "string" && payload.title.trim()) ||
    (typeof payload.summary === "string" && payload.summary.trim()) ||
    "";
  const calStart = typeof payload.start === "string" ? payload.start.trim() : "";
  const calEnd = typeof payload.end === "string" ? payload.end.trim() : "";
  const calLocation =
    typeof payload.location === "string" ? payload.location.trim() : "";
  const calAttendees = Array.isArray(payload.attendees)
    ? payload.attendees.map(String).filter(Boolean)
    : [];
  const hasCalPreview = brand === "calendar" && Boolean(calTitle && calStart);
  const calParts = hasCalPreview
    ? parseCalendarDateParts(calStart, calEnd || undefined)
    : null;

  const statusBadge = card.executing
    ? { label: "Ejecutando…", cls: "is-warn" }
    : card.rejected
      ? {
          label: card.actionType === "add_task" ? "Ignorado" : "Cancelado",
          cls: "",
        }
      : card.resultStatus === "ok"
        ? {
            label:
              card.actionType === "add_task"
                ? "En Inbox ✓"
                : brand === "calendar"
                  ? "Agendado ✓"
                  : brand === "gmail"
                    ? "Enviado ✓"
                    : "Listo ✓",
            cls: "is-ok",
          }
        : card.resultStatus === "error"
          ? { label: "Error", cls: "is-err" }
          : null;

  const isCompletedOk =
    card.chosen && !card.rejected && !card.executing && card.resultStatus === "ok";

  return (
    <div
      className={`soft-surface decision-card${brand ? ` is-brand-${brand}` : ""}`}
    >
      <div className="rich-card-head" style={{ padding: 0, borderBottom: 0 }}>
        <div className="rich-card-brand">
          {brand === "gmail" && <GmailLogo size={17} />}
          {brand === "calendar" && <GoogleCalendarLogo size={17} />}
          {brand === "mcp" && <McpLogo size={16} />}
          <span
            style={{
              fontSize: 12,
              fontWeight: 500,
              color: brand ? "var(--ink-1)" : "var(--ink-3)",
            }}
          >
            {card.threadTitle}
          </span>
        </div>
        <div className="rich-card-head-right">
          {statusBadge && (
            <span className={`rich-status-pill mono ${statusBadge.cls}`}>
              {statusBadge.label}
            </span>
          )}
          {hasLinkedThread && onOpenThread && (
            <button
              type="button"
              className="btn-ghost"
              style={{ fontSize: 12, padding: "2px 6px" }}
              onClick={onOpenThread}
            >
              Ver ›
            </button>
          )}
        </div>
      </div>

      {!isCompletedOk && (
        <div
          style={{
            fontSize: 13.5,
            lineHeight: 1.45,
            color: "var(--ink-1)",
          }}
        >
          <RichText text={card.question} />
        </div>
      )}

      {hasGmailPreview ? (
        <div className="decision-preview-box">
          {gmailFrom && (
            <div className="rich-meta-row">
              <span className="rich-meta-key">De</span>
              <span className="rich-meta-val">{gmailFrom}</span>
            </div>
          )}
          {gmailTo && (
            <div className="rich-meta-row">
              <span className="rich-meta-key">Para</span>
              <span className="rich-meta-val mono">{gmailTo}</span>
            </div>
          )}
          {gmailSubject && (
            <div className="rich-meta-row">
              <span className="rich-meta-key">Asunto</span>
              <span className="rich-meta-val" style={{ fontWeight: 600 }}>
                {gmailSubject}
              </span>
            </div>
          )}
          {gmailReason && (
            <div className="decision-reason-pill">
              <SparkIcon size={12} />
              <span>{gmailReason}</span>
            </div>
          )}
          {gmailBody && (
            <div className="decision-preview-body">{gmailBody.slice(0, 320)}</div>
          )}
        </div>
      ) : hasCalPreview && calParts ? (
        <div className="decision-preview-box decision-cal-preview">
          <div className="rich-cal-tile" aria-hidden="true">
            <div className="rich-cal-tile-month">{calParts.month}</div>
            <div className="rich-cal-tile-day">{calParts.day}</div>
            {calParts.weekday && (
              <div className="rich-cal-tile-wk">{calParts.weekday}</div>
            )}
          </div>
          <div className="rich-cal-details">
            <div className="rich-cal-title">{calTitle}</div>
            <div className="rich-cal-time mono">{calParts.timeRange}</div>
            {calLocation && (
              <div className="rich-cal-row">{calLocation}</div>
            )}
            {calAttendees.length > 0 && (
              <div className="rich-cal-attendees">
                {calAttendees.slice(0, 3).map((a) => (
                  <span key={a} className="domain-pill mono">
                    {a}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        card.detailLines &&
        card.detailLines.length > 0 && (
          <div className="decision-details mono">
            {card.detailLines.map((line, i) => (
              <div key={`${messageId}-d-${i}`}>{line}</div>
            ))}
          </div>
        )
      )}

      {isCompletedOk ? (
        <div className="decision-done-bar">
          <span className="decision-done-text">
            <span style={{ color: "var(--sig-ok)", fontWeight: 600 }}>✓</span>{" "}
            {card.resultSummary || "Acción completada"}
          </span>
          {card.resultUrl && (
            <a
              href={card.resultUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-outline rich-meet-btn"
            >
              {brand === "calendar"
                ? "Abrir en Calendar ↗"
                : brand === "gmail"
                  ? "Abrir en Gmail ↗"
                  : "Abrir enlace ↗"}
            </a>
          )}
        </div>
      ) : (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className="decision-opt"
            style={{ flex: 1, minWidth: 160 }}
            disabled={card.chosen || card.executing}
            onClick={onTrigger}
          >
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {card.executing ? (
                <span className="spin-arc" aria-hidden="true" />
              ) : (
                <span
                  className="mono"
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 6,
                    background: "var(--bg-soft)",
                    color: "var(--ink-2)",
                    fontSize: 12,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  A
                </span>
              )}
              <span>
                {card.executing ? "Ejecutando…" : card.optionLabel}
              </span>
            </span>
            <span
              style={{
                color: card.chosen
                  ? card.rejected
                    ? "var(--ink-3)"
                    : card.resultStatus === "error"
                      ? "var(--sig-err)"
                      : "var(--sig-ok)"
                  : "var(--ink-3)",
              }}
            >
              {card.executing
                ? ""
                : card.chosen
                  ? card.rejected || card.resultStatus === "error"
                    ? "✕"
                    : "✓"
                  : "›"}
            </span>
          </button>

          {card.rejectLabel && !card.chosen && (
            <button
              type="button"
              className="btn-outline"
              style={{ padding: "8px 12px" }}
              onClick={onReject}
            >
              {card.rejectLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
});
