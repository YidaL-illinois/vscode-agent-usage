const MINUTE_MS = 60_000;

export function clampIntervalMinutes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 5;
  return Math.min(60, Math.max(1, value));
}

export function nextDelayMs(
  intervalMinutes: number,
  consecutiveFailures: number,
  transientFailure: boolean,
): number {
  const interval = clampIntervalMinutes(intervalMinutes) * MINUTE_MS;
  if (!transientFailure) return interval;
  const attempts = Math.min(10, Math.max(0, consecutiveFailures));
  return Math.min(interval * 2 ** attempts, Math.max(30 * MINUTE_MS, interval));
}

export function isDue(nextDueAt: number | undefined, now: number): boolean {
  return nextDueAt === undefined || nextDueAt <= now;
}
