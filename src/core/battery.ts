import type { DrivingWindow, UsageWindow } from './types';

export function windowLength(window: UsageWindow): number {
  if (window.windowSeconds !== undefined) return window.windowSeconds;
  const units = { d: 86400, h: 3600, m: 60 } as const;
  const match = /^(\d+)([dhm])$/.exec(window.label);
  return match ? Number(match[1]) * units[match[2] as keyof typeof units] : Infinity;
}

export function drivingWindow(windows: readonly UsageWindow[], mode: DrivingWindow): UsageWindow | undefined {
  const precedes = (window: UsageWindow, current: UsageWindow) => {
    switch (mode) {
      case 'short': return windowLength(window) < windowLength(current);
      case 'long': return windowLength(window) > windowLength(current);
      case 'tightest': return window.usedPercent > current.usedPercent;
    }
  };
  return windows.reduce<UsageWindow | undefined>(
    (current, window) => !current || precedes(window, current) ? window : current, undefined,
  );
}

export function remainingPercent(usedPercent: number): number {
  return Math.max(0, Math.min(100, 100 - Math.round(usedPercent)));
}

export function batteryIcon(remaining: number): string {
  return `ab-battery-${remaining}`;
}

export function validResetAt(resetAt: number | undefined): resetAt is number {
  return resetAt !== undefined && Number.isFinite(new Date(resetAt).getTime());
}

export function formatCountdown(resetAt: number | undefined, now: number): string | undefined {
  if (!validResetAt(resetAt) || resetAt <= now) return undefined;
  const minutes = Math.floor((resetAt - now) / 60_000);
  if (minutes === 0) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const remainingMinutes = minutes % 60;
    return remainingMinutes === 0 ? `${hours}h` : `${hours}h${remainingMinutes}m`;
  }
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours === 0 ? `${days}d` : `${days}d${remainingHours}h`;
}

export function recoveryCountdown(windows: readonly UsageWindow[], now: number): string | undefined {
  const full = windows.filter((window) => window.usedPercent >= 100);
  const resets = (full.length ? full : windows).map((window) => window.resetAt).filter(validResetAt);
  return formatCountdown(Math.max(...resets), now);
}
