import type {
  CalendarConflict,
  CalendarEventSummary,
} from "@agente-proactivo/shared";

const MEET_LINK_RE =
  /https?:\/\/(?:meet\.google\.com\/[a-z0-9-]+|(?:[\w-]+\.)?zoom\.us\/j\/[^\s<>"]+|teams\.microsoft\.com\/l\/meetup-join\/[^\s<>"]+)/i;

function unescapeIcsText(raw: string): string {
  return raw
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();
}

function parseIcsDateValue(
  value: string,
  params: string,
): { iso: string; allDay: boolean } | null {
  const clean = value.trim();
  const isDateOnly =
    /VALUE=DATE\b/i.test(params) || /^\d{8}$/.test(clean);

  if (isDateOnly) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(clean);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0);
    return { iso: d.toISOString(), allDay: true };
  }

  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(clean);
  if (!m) {
    const parsed = Date.parse(clean);
    if (Number.isNaN(parsed)) return null;
    return { iso: new Date(parsed).toISOString(), allDay: false };
  }

  const [, y, mo, da, h, mi, s, z] = m;
  const date = z
    ? new Date(
        Date.UTC(
          Number(y),
          Number(mo) - 1,
          Number(da),
          Number(h),
          Number(mi),
          Number(s),
        ),
      )
    : new Date(
        Number(y),
        Number(mo) - 1,
        Number(da),
        Number(h),
        Number(mi),
        Number(s),
      );
  return { iso: date.toISOString(), allDay: false };
}

/**
 * Lightweight RFC 5545 ICS parser for zero-token Google Calendar synchronization.
 */
export function parseIcsEvents(
  icsText: string,
  opts: {
    fromDate?: Date;
    daysAhead?: number;
    calendarName?: string | null;
  } = {},
): CalendarEventSummary[] {
  const now = opts.fromDate ?? new Date();
  const daysAhead = Math.max(1, opts.daysAhead ?? 7);
  const windowStart = new Date(now.getTime() - 2 * 3_600_000).getTime();
  const windowEnd = new Date(
    now.getTime() + daysAhead * 86_400_000,
  ).getTime();

  // RFC 5545 line unfolding (CRLF/LF followed by single space or tab)
  const unfolded = icsText.replace(/\r?\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);

  let calendarName = opts.calendarName ?? null;
  const events: CalendarEventSummary[] = [];

  let inEvent = false;
  let uid = "";
  let summary = "";
  let start: { iso: string; allDay: boolean } | null = null;
  let end: { iso: string; allDay: boolean } | null = null;
  let location = "";
  let description = "";
  let attendees: string[] = [];
  let status = "";

  const reset = () => {
    uid = "";
    summary = "";
    start = null;
    end = null;
    location = "";
    description = "";
    attendees = [];
    status = "";
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line === "BEGIN:VEVENT") {
      inEvent = true;
      reset();
      continue;
    }

    if (line === "END:VEVENT") {
      inEvent = false;
      if (
        start &&
        summary &&
        status.toUpperCase() !== "CANCELLED"
      ) {
        const startMs = Date.parse(start.iso);
        const endIso =
          end?.iso ??
          new Date(startMs + (start.allDay ? 86_400_000 : 3_600_000)).toISOString();
        const endMs = Date.parse(endIso);

        if (endMs >= windowStart && startMs <= windowEnd) {
          const meetMatch =
            MEET_LINK_RE.exec(location) ?? MEET_LINK_RE.exec(description);
          events.push({
            id: uid || `ics_${startMs}_${summary.slice(0, 12)}`,
            title: summary,
            start: start.iso,
            end: endIso,
            allDay: start.allDay,
            location: location || null,
            attendees,
            meetLink: meetMatch ? meetMatch[0] : null,
            calendarName,
          });
        }
      }
      reset();
      continue;
    }

    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const left = line.slice(0, colonIdx);
    const val = line.slice(colonIdx + 1);
    const semiIdx = left.indexOf(";");
    const prop = (semiIdx === -1 ? left : left.slice(0, semiIdx)).toUpperCase();
    const params = semiIdx === -1 ? "" : left.slice(semiIdx + 1);

    if (!inEvent) {
      if (prop === "X-WR-CALNAME" && !calendarName) {
        calendarName = unescapeIcsText(val);
      }
      continue;
    }

    switch (prop) {
      case "UID":
        uid = val.trim();
        break;
      case "SUMMARY":
        summary = unescapeIcsText(val);
        break;
      case "DTSTART":
        start = parseIcsDateValue(val, params);
        break;
      case "DTEND":
        end = parseIcsDateValue(val, params);
        break;
      case "LOCATION":
        location = unescapeIcsText(val);
        break;
      case "DESCRIPTION":
        description = unescapeIcsText(val);
        break;
      case "STATUS":
        status = val.trim();
        break;
      case "ATTENDEE": {
        const email = val.replace(/^mailto:/i, "").trim();
        if (email) attendees.push(email);
        break;
      }
    }
  }

  events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return events;
}

/**
 * Pure deterministic overlap detector for timed calendar events.
 */
export function detectCalendarConflicts(
  events: CalendarEventSummary[],
): CalendarConflict[] {
  const timed = events
    .filter((e) => !e.allDay)
    .map((e) => ({
      event: e,
      startMs: Date.parse(e.start),
      endMs: Date.parse(e.end),
    }))
    .filter((x) => !Number.isNaN(x.startMs) && !Number.isNaN(x.endMs) && x.endMs > x.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  const conflicts: CalendarConflict[] = [];
  for (let i = 0; i < timed.length; i++) {
    for (let j = i + 1; j < timed.length; j++) {
      if (timed[j].startMs >= timed[i].endMs) break;
      conflicts.push({
        eventA: timed[i].event.title,
        eventB: timed[j].event.title,
        overlapStart: new Date(
          Math.max(timed[i].startMs, timed[j].startMs),
        ).toISOString(),
      });
    }
  }
  return conflicts;
}
