import { describe, expect, it } from "vitest";
import { addDays, formatDate, formatDateTime, isValidDate, istDate, istTime, istToEpoch, parseTime } from "../src/time";

describe("IST conversion", () => {
  it("changes date at IST midnight, not UTC midnight", () => {
    expect(istDate(Date.parse("2026-12-16T18:29:59Z"))).toBe("2026-12-16");
    expect(istDate(Date.parse("2026-12-16T18:30:00Z"))).toBe("2026-12-17");
    expect(istDate(Date.parse("2026-12-31T18:30:00Z"))).toBe("2027-01-01");
  });

  it("converts an IST date and time to a moment and back", () => {
    const at = istToEpoch("2026-12-17", "09:00");
    expect(new Date(at).toISOString()).toBe("2026-12-17T03:30:00.000Z");
    expect([istDate(at), istTime(at)]).toEqual(["2026-12-17", "09:00"]);
  });
});

describe("dates", () => {
  it.each([["2026-12-31", 1, "2027-01-01"], ["2028-02-28", 1, "2028-02-29"], ["2026-03-01", -1, "2026-02-28"]])(
    "adds days to %s",
    (date, days, expected) => expect(addDays(date, days)).toBe(expected),
  );

  it.each(["2026-12-17", "2028-02-29"])("accepts %s", (date) => expect(isValidDate(date)).toBe(true));
  it.each(["2026-02-29", "2026-02-30", "2026-13-01", "2026-1-1", "17-12-2026", "", "tomorrow"])(
    "rejects %j",
    (date) => expect(isValidDate(date)).toBe(false),
  );
});

describe("parseTime", () => {
  it.each([
    ["18:30", "18:30"], ["9:05", "09:05"], ["00:00", "00:00"], ["6:30 PM", "18:30"],
    ["6:30pm", "18:30"], ["12:00 AM", "00:00"], ["12:15 pm", "12:15"], ["  7:00 am ", "07:00"],
  ])("reads %j", (text, expected) => expect(parseTime(text)).toBe(expected));

  it.each(["24:00", "18:60", "18:30 PM", "0:30 AM", "6", "6pm", "630", "at 6:30", ""])(
    "rejects %j",
    (text) => expect(parseTime(text)).toBeNull(),
  );
});

describe("display", () => {
  const now = istToEpoch("2026-12-17", "10:00");

  it("shows the year only when it is not the current one", () => {
    expect(formatDate("2026-12-17", now)).toBe("Thu 17 Dec");
    expect(formatDate("2027-01-01", now)).toBe("Fri 1 Jan 2027");
  });

  it.each([["00:05", "12:05 AM"], ["12:00", "12:00 PM"], ["18:30", "6:30 PM"]])("shows %s as %s", (time, shown) =>
    expect(formatDateTime(istToEpoch("2026-12-17", time), now)).toBe(`Thu 17 Dec, ${shown}`),
  );
});
