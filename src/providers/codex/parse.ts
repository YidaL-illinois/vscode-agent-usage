export interface UsageWindow {
  usedPercent: number;
  windowSeconds?: number;
  resetAt?: number;
  label: string;
  longLabel: string;
}

export interface UsageSnapshot {
  plan?: string;
  primary?: UsageWindow;
  secondary?: UsageWindow;
  limitReached: boolean;
  fetchedAt: number;
  fieldNames: string[];
}

export class SchemaError extends Error {
  override name = 'SchemaError';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}

function labels(seconds: number): Pick<UsageWindow, 'label' | 'longLabel'> {
  if (seconds % 86400 === 0) return { label: `${seconds / 86400}d`, longLabel: `${seconds / 86400} 天` };
  if (seconds % 3600 === 0) return { label: `${seconds / 3600}h`, longLabel: `${seconds / 3600} 小时` };
  const minutes = Math.round(seconds / 60);
  return { label: `${minutes}m`, longLabel: `${minutes} 分钟` };
}

function parseWindow(value: unknown, defaultSeconds: number, now: number): UsageWindow | undefined {
  if (!isObject(value)) return undefined;
  const used = finiteNumber(value.used_percent);
  if (used === undefined) return undefined;

  const seconds = finiteNumber(value.limit_window_seconds);
  const absolute = finiteNumber(value.reset_at);
  const relative = finiteNumber(value.reset_after_seconds);
  let resetAt: number | undefined;
  if (absolute !== undefined && absolute > 0) {
    resetAt = absolute > 1e12 ? absolute : absolute * 1000;
  } else if (relative !== undefined && relative >= 0) {
    resetAt = now + relative * 1000;
  }

  return {
    usedPercent: Math.min(100, Math.max(0, used)),
    windowSeconds: seconds,
    resetAt,
    ...labels(seconds ?? defaultSeconds),
  };
}

export function parseUsage(body: unknown, now: number): UsageSnapshot {
  if (!isObject(body)) throw new SchemaError('响应顶层不是对象');
  const rateLimit = body.rate_limit;
  if (!isObject(rateLimit)) throw new SchemaError('响应缺少有效的 rate_limit 对象');

  const primary = parseWindow(rateLimit.primary_window, 18000, now);
  const secondary = parseWindow(rateLimit.secondary_window, 604800, now);
  if (!primary && !secondary) throw new SchemaError('响应缺少有效的用量窗口');

  return {
    plan: typeof body.plan_type === 'string' && body.plan_type.trim() ? body.plan_type : undefined,
    primary,
    secondary,
    limitReached: rateLimit.limit_reached === true || rateLimit.allowed === false,
    fetchedAt: now,
    fieldNames: [...Object.keys(body).sort(), ...Object.keys(rateLimit).sort().map((key) => `rate_limit.${key}`)],
  };
}
