import type { Button } from "./telegram";
import { istDate } from "./time";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** A month (YYYY-MM) as buttons. Days that have passed are blank. */
export function calendar(month: string, now: number, data: (action: string, value: string) => string): Button[][] {
  const today = istDate(now);
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1;
  const blank: Button = { text: " ", callback_data: "noop" };
  const go = (text: string, target: string) => ({ text, callback_data: data("month", target) });

  const days: Button[] = [];
  // Weeks start on Monday.
  const leading = (new Date(Date.UTC(year, index, 1)).getUTCDay() + 6) % 7;
  for (let i = 0; i < leading; i++) days.push(blank);
  const count = new Date(Date.UTC(year, index + 1, 0)).getUTCDate();
  for (let day = 1; day <= count; day++) {
    const date = `${month}-${String(day).padStart(2, "0")}`;
    days.push(date < today ? blank : { text: String(day), callback_data: data("date", date) });
  }
  while (days.length % 7 !== 0) days.push(blank);

  const rows: Button[][] = [
    [
      month > today.slice(0, 7) ? go("‹", shiftMonth(year, index - 1)) : blank,
      { text: `${MONTH_NAMES[index]} ${year}`, callback_data: "noop" },
      go("›", shiftMonth(year, index + 1)),
    ],
    ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((text) => ({ text, callback_data: "noop" })),
  ];
  for (let i = 0; i < days.length; i += 7) rows.push(days.slice(i, i + 7));
  return rows;
}

function shiftMonth(year: number, index: number): string {
  return new Date(Date.UTC(year, index, 1)).toISOString().slice(0, 7);
}
