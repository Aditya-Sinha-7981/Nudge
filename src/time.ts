/** IST has no daylight saving, so a fixed offset is always right. */
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The IST calendar date (YYYY-MM-DD) at a moment. */
export function istDate(at: number): string {
  return new Date(at + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** The IST time (HH:MM) at a moment. */
export function istTime(at: number): string {
  return new Date(at + IST_OFFSET_MS).toISOString().slice(11, 16);
}

/** The moment of an IST date and time. Both must already be valid. */
export function istToEpoch(date: string, time: string): number {
  return Date.parse(`${date}T${time}:00Z`) - IST_OFFSET_MS;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** True for a real calendar date written as YYYY-MM-DD. */
export function isValidDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const at = Date.parse(`${date}T00:00:00Z`);
  // Some impossible dates, such as 30 February, roll over instead of failing.
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(date);
}

/** Reads "18:30" or "6:30 PM" as HH:MM. Returns null for anything else. */
export function parseTime(text: string): string | null {
  const match = /^(\d{1,2}):(\d{2})(?:\s*(am|pm))?$/i.exec(text.trim());
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const half = match[3]?.toLowerCase();
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === "pm" ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

/** "Thu" for a YYYY-MM-DD date. */
export function formatWeekday(date: string): string {
  return WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]!;
}

/** "Thu 17 Dec", with the year added when it is not the current one. */
export function formatDate(date: string, now: number): string {
  const day = new Date(`${date}T00:00:00Z`);
  const year = date.slice(0, 4);
  const text = `${formatWeekday(date)} ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}`;
  return year === istDate(now).slice(0, 4) ? text : `${text} ${year}`;
}

/** "Thu 17 Dec, 6:30 PM" in IST. */
export function formatDateTime(at: number, now: number): string {
  const [hour = 0, minute = 0] = istTime(at).split(":").map(Number);
  return `${formatDate(istDate(at), now)}, ${hour % 12 || 12}:${pad(minute)} ${hour < 12 ? "AM" : "PM"}`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
