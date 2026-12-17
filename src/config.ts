export interface DigestSlot {
  /** IST time, HH:MM. */
  time: string;
  /** Whether unscheduled tasks are included. */
  unscheduled: boolean;
  /** Whether to send a message when there is nothing to list. */
  sendWhenEmpty: boolean;
}

/** In time order. The first always sends, so that a missing one shows that something is broken. */
export const DIGEST_SLOTS: readonly DigestSlot[] = [
  { time: "09:00", unscheduled: true, sendWhenEmpty: true },
  { time: "12:30", unscheduled: false, sendWhenEmpty: false },
  { time: "17:00", unscheduled: false, sendWhenEmpty: false },
  { time: "21:00", unscheduled: false, sendWhenEmpty: false },
];

/** IST time that a "Tomorrow" snooze means. */
export const SNOOZE_TOMORROW_TIME = "09:00";
