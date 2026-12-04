import { deepEqual, equal, throws } from 'node:assert/strict';
import { test } from 'node:test';
import { parseUsage, SchemaError } from '../src/providers/codex/parse';

const NOW = 1_796_200_000_000;

test('parses the two usage windows and sorts field names within each level', () => {
  const result = parseUsage({
    rate_limit: {
      secondary_window: { used_percent: 35, limit_window_seconds: 604800, reset_at: 1796547600 },
      primary_window: { used_percent: 12, limit_window_seconds: 18000, reset_at: 1796224800, reset_after_seconds: 10 },
      limit_reached: false,
      allowed: true,
    },
    plan_type: 'plus',
    credits: null,
    additional_rate_limits: [],
  }, NOW);

  deepEqual(result, {
    plan: 'plus',
    primary: { usedPercent: 12, windowSeconds: 18000, resetAt: 1_796_224_800_000, label: '5h', longLabel: '5 小时' },
    secondary: { usedPercent: 35, windowSeconds: 604800, resetAt: 1_796_547_600_000, label: '7d', longLabel: '7 天' },
    limitReached: false,
    fetchedAt: NOW,
    fieldNames: [
      'additional_rate_limits', 'credits', 'plan_type', 'rate_limit',
      'rate_limit.allowed', 'rate_limit.limit_reached', 'rate_limit.primary_window', 'rate_limit.secondary_window',
    ],
  });
});

test('accepts a null primary window and an empty plan', () => {
  const result = parseUsage({ plan_type: '', rate_limit: { primary_window: null, secondary_window: { used_percent: 0 } } }, NOW);
  equal(result.primary, undefined);
  equal(result.secondary?.usedPercent, 0);
  equal(result.plan, undefined);
});

test('accepts a missing primary window with only 7d usage', () => {
  const result = parseUsage({ rate_limit: { secondary_window: { used_percent: 35 } } }, NOW);
  equal(result.primary, undefined);
  equal(result.secondary?.label, '7d');
  equal(result.secondary?.usedPercent, 35);
});

test('accepts a null secondary window with only 5h usage', () => {
  const result = parseUsage({ rate_limit: { primary_window: { used_percent: 12 }, secondary_window: null } }, NOW);
  equal(result.primary?.label, '5h');
  equal(result.primary?.usedPercent, 12);
  equal(result.secondary, undefined);
});

for (const [name, flags] of [
  ['limit_reached is true', { limit_reached: true, allowed: true }],
  ['allowed is false', { limit_reached: false, allowed: false }],
] as const) {
  test(`reports the limit reached when ${name}`, () => {
    const result = parseUsage({ rate_limit: { ...flags, primary_window: { used_percent: 5 } } }, NOW);
    equal(result.limitReached, true);
  });
}

test('uses reset_after_seconds when reset_at is unavailable or nonpositive', () => {
  const result = parseUsage({ rate_limit: {
    primary_window: { used_percent: 1, reset_after_seconds: '120' },
    secondary_window: { used_percent: 1, reset_at: 0, reset_after_seconds: 0 },
  } }, NOW);
  equal(result.primary?.resetAt, NOW + 120_000);
  equal(result.secondary?.resetAt, NOW);
});

test('keeps an absolute millisecond reset_at and ignores a negative relative reset', () => {
  const result = parseUsage({ rate_limit: {
    primary_window: { used_percent: 1, reset_at: '1796224800000' },
    secondary_window: { used_percent: 1, reset_after_seconds: -1 },
  } }, NOW);
  equal(result.primary?.resetAt, 1_796_224_800_000);
  equal(result.secondary?.resetAt, undefined);
});

for (const [input, expected] of [[130, 100], [-5, 0], ['42', 42]] as const) {
  test(`parses and clamps used_percent ${JSON.stringify(input)}`, () => {
    const result = parseUsage({ rate_limit: { primary_window: { used_percent: input } } }, NOW);
    equal(result.primary?.usedPercent, expected);
  });
}

test('ignores a window missing used_percent', () => {
  const result = parseUsage({ rate_limit: { primary_window: { reset_at: 1200 }, secondary_window: { used_percent: 42 } } }, NOW);
  equal(result.primary, undefined);
  equal(result.secondary?.usedPercent, 42);
});

for (const [name, body] of [
  ['body is not an object', null],
  ['rate_limit is missing', {}],
  ['rate_limit is the wrong type', { rate_limit: [] }],
  ['both windows are invalid', { rate_limit: { primary_window: { used_percent: 'unknown' }, secondary_window: null } }],
] as const) {
  test(`throws SchemaError when ${name}`, () => {
    throws(() => parseUsage(body, NOW), SchemaError);
  });
}

for (const [seconds, label, longLabel] of [
  [18000, '5h', '5 小时'], [604800, '7d', '7 天'], ['7200', '2h', '2 小时'],
  [5400, '90m', '90 分钟'], [5431, '91m', '91 分钟'],
] as const) {
  test(`labels a ${seconds}-second window`, () => {
    const { primary } = parseUsage({ rate_limit: { primary_window: { used_percent: 1, limit_window_seconds: seconds } } }, NOW);
    equal(primary?.windowSeconds, Number(seconds));
    equal(primary?.label, label);
    equal(primary?.longLabel, longLabel);
  });
}

test('uses primary and secondary labels when window duration is missing', () => {
  const { primary, secondary } = parseUsage({ rate_limit: {
    primary_window: { used_percent: 1 }, secondary_window: { used_percent: 2 },
  } }, NOW);
  deepEqual([primary?.label, primary?.longLabel, primary?.windowSeconds], ['5h', '5 小时', undefined]);
  deepEqual([secondary?.label, secondary?.longLabel, secondary?.windowSeconds], ['7d', '7 天', undefined]);
});
