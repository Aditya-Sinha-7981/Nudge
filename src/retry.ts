const MINUTE_MS = 60_000;
const MAX_DELAY_MS = 60 * MINUTE_MS;

/** How long a claim lasts. If the Worker stops before confirming, another run retries after this. */
export const CLAIM_MS = 2 * MINUTE_MS;

/** Waits 1 minute, then 2, 4 and so on up to an hour, or as long as Telegram asked if it did. */
export function retryDelay(attempts: number, retryAfterMs?: number): number {
  return retryAfterMs ?? Math.min(MINUTE_MS * 2 ** (attempts - 1), MAX_DELAY_MS);
}
