import { deepEqual, equal, match } from 'node:assert/strict';
import { test } from 'node:test';
import { formatAbsoluteTime, formatRelativeTime, normalizeThresholds, render } from '../src/core/format';
import { codexProvider } from '../src/providers/codex';
import type { ErrorKind, Language, ResolvedSettings, UsageWindow, ViewState } from '../src/core/types';

process.env.TZ = 'UTC';
const now = Date.UTC(2026, 11, 2, 12);
const minute = 60_000;
const short: UsageWindow = { id: 'primary', label: '5h', windowSeconds: 18_000, usedPercent: 2, resetAt: now + 3 * 60 * minute };
const long: UsageWindow = { id: 'secondary', label: '7d', windowSeconds: 604_800, usedPercent: 9 };
const ready = (windows: UsageWindow[], limitReached = false): Extract<ViewState, {kind: 'ok'}> =>
  ({ kind: 'ok', snapshot: { windows, limitReached, fetchedAt: now, plan: 'prolite', fieldNames: [] } });
const settings: ResolvedSettings = {
  agents: ['auto'], display: 'battery', agentLabel: 'letter', drivingWindow: 'short', refreshIntervalMinutes: 5,
  thresholds: {warning: 80, critical: 95}, pauseWhenUnfocused: true, language: 'en', codexHome: '/test',
};

const errors: [ErrorKind, string, boolean][] = [
  ['not_logged_in', 'account', false], ['credential_unavailable', 'key', false],
  ['unsupported_auth', 'circle-slash', false], ['auth_expired', 'warning', true],
  ['network', 'cloud-offline', false], ['api_error', 'question', true],
];
for (const language of ['en', 'zh-cn'] as const) {
  for (const [display, amount, countdown, blockedAmount, blockedCountdown] of [
    ['battery', '$(ab-battery-98)', '', '$(ab-battery-0)', '3h'],
    ['batteryCountdown', '$(ab-battery-98)', '3h', '$(ab-battery-0)', '3h'],
    ['text', '98%', '· 3h', '0%', '· 3h'],
  ] as const) {
    const busyAmount = display === 'text' ? amount : '$(sync~spin)';
    const draw = (state: ViewState, busy = false) => render(codexProvider, state, { ...settings, display, language }, now, busy);
    test(`${language} ${display}: loading, normal, stale, limit and manual refresh`, () => {
      const normal = ready([long, short]);
      equal(draw({ kind: 'loading' }).main, 'C $(sync~spin)');
      equal(draw({ kind: 'loading' }).color, undefined);
      equal(draw(normal).main, `C ${amount}`);
      equal(draw(normal).countdown, countdown);
      equal(draw(normal).color, undefined);
      equal(draw(normal, true).main, `C ${busyAmount}`);
      equal(draw(normal, true).countdown, countdown);
      equal(draw(normal, true).accessibilityLabel, draw(normal).accessibilityLabel);
      const stale = { ...normal, stale: { error: 'network' as const, message: 'ETIMEDOUT' } };
      equal(draw(stale).main, `C ${amount}`);
      equal(draw(stale).countdown, [countdown, '$(history)'].filter(Boolean).join(' '));
      match(draw(stale).tooltip, language === 'en' ? /Last refresh failed \(Network error: ETIMEDOUT\)/ : /最近一次刷新失败（网络错误：ETIMEDOUT）/);
      const blocked = ready([short, long], true);
      equal(draw(blocked).main, `C ${blockedAmount}`);
      equal(draw(blocked).countdown, blockedCountdown);
      equal(draw(blocked).color, 'agentBattery.criticalForeground');
      equal(draw(blocked, true).main, display === 'text' ? 'C 0%' : 'C $(sync~spin)');
      equal(draw(blocked, true).countdown, blockedCountdown);
      match(draw(blocked).tooltip, language === 'en' ? /Limit reached/ : /已触顶/);
    });
    for (const [error, icon, warn] of errors) {
      test(`${language} ${display}: ${error} icon, foreground and manual refresh`, () => {
        const state = { kind: 'error', error, consecutiveAuthExpired: 3, detail: 'a|b' } as const;
        const result = draw(state);
        equal(result.main, `C $(${icon})`);
        equal(draw(state, true).main, 'C $(sync~spin)');
        equal(draw(state, true).accessibilityLabel, result.accessibilityLabel);
        equal(result.countdown, '');
        equal(result.color, warn ? 'agentBattery.warningForeground' : undefined);
        match(result.tooltip, /a\\\|b/);
        if (error === 'auth_expired') {
          const retry = language === 'en' ? /Failed 3 times/ : /已连续失败 3 次/;
          match(result.tooltip, retry);
          equal(retry.test(draw({ ...state, consecutiveAuthExpired: 1 }).tooltip), false);
        }
      });
    }
  }
  test(`${language}: uses ordered windows, localized time, unknown reset and exact percentages`, () => {
    const draw = (windows: UsageWindow[]) => render(codexProvider, ready(windows), { ...settings, language }, now).tooltip;
    const localizedRows = language === 'en'
      ? ['| 5 hours | 98% | 2% | Today 15:00 (in 3h) |', '| 7 days | 91% | 9% | Unknown |']
      : ['| 5 小时 | 98% | 2% | 今天 15:00（3 小时后） |', '| 7 天 | 91% | 9% | 未知 |'];
    const both = draw([long, short]);
    equal(both.split('\n')[0], '**Codex** · Pro Lite');
    deepEqual(both.split('\n').slice(4, 6), localizedRows);
    equal(draw([long]).split('\n')[4], localizedRows[1]);
  });
}

for (const [agentLabel, iconId, expected] of [
  ['icon', 'ab-agent-codex', '$(ab-agent-codex)'], ['icon', undefined, 'C'],
  ['letter', 'ab-agent-codex', 'C'], ['letter', undefined, 'C'],
] as const) {
  test(`${agentLabel} label with ${iconId ?? 'no iconId'} across status and text modes`, () => {
    const provider = { ...codexProvider, iconId };
    const normal = ready([short]);
    const draw = (state: ViewState, display: ResolvedSettings['display'] = 'battery') =>
      render(provider, state, { ...settings, agentLabel, display }, now);
    equal(draw(normal).main, `${expected} $(ab-battery-98)`);
    equal(draw(normal, 'text').main, `${expected} 98%`);
    equal(draw({ kind: 'loading' }).main, `${expected} $(sync~spin)`);
    equal(draw({ kind: 'error', error: 'network', consecutiveAuthExpired: 0 }).main, `${expected} $(cloud-offline)`);
  });
}

test('uses the driving window for thresholds, with inclusive warning and critical boundaries', () => {
  const percent = (used: number) => ready([{ ...short, usedPercent: used }, { ...long, usedPercent: 99 }]);
  for (const [used, color] of [
    [79.9, undefined], [80, 'agentBattery.warningForeground'], [95, 'agentBattery.criticalForeground'],
  ] as const) equal(render(codexProvider, percent(used), settings, now).color, color);
  deepEqual(normalizeThresholds(110, 0), { warning: 1, critical: 100, swapped: true });
  deepEqual(normalizeThresholds('80', NaN), { warning: 80, critical: 95, swapped: false });
});

test('suppresses expired or missing reset times and chooses the latest full-window reset', () => {
  const draw = (windows: UsageWindow[], blocked = false) =>
    render(codexProvider, ready(windows, blocked), { ...settings, display: 'batteryCountdown' }, now);
  equal(draw([long]).countdown, '');
  equal(draw([{ ...short, resetAt: now - 1 }]).countdown, '');
  equal(draw([long], true).hasCountdown, false);
  equal(draw([
    { ...short, usedPercent: 100 }, { ...long, usedPercent: 100, resetAt: now + 240 * minute },
    { ...short, resetAt: now + 300 * minute },
  ], true).countdown, '4h');
});

test('formats today, tomorrow and other dates in English and Chinese', () => {
  const cases: [number, string, string][] = [
    [Date.UTC(2026, 11, 2, 15, 20), 'Today 15:20', '今天 15:20'],
    [Date.UTC(2026, 11, 3, 8, 5), 'Tomorrow 08:05', '明天 08:05'],
    [Date.UTC(2026, 11, 6, 9), 'Dec 6, 09:00', '12月6日 09:00'],
  ];
  for (const [resetAt, en, zh] of cases) {
    equal(formatAbsoluteTime(resetAt, now, 'en'), en);
    equal(formatAbsoluteTime(resetAt, now, 'zh-cn'), zh);
  }
});

test('formats all relative-time branches in English and Chinese', () => {
  const cases: [number, string, string][] = [
    [0, 'resetting now', '即将重置'], [0.5, 'in <1m', '不到 1 分钟后'], [45, 'in 45m', '45 分钟后'],
    [200, 'in 3h 20m', '3 小时 20 分后'], [180, 'in 3h', '3 小时后'],
    [48 * 60 + 240, 'in 2d 4h', '2 天 4 小时后'], [48 * 60, 'in 2d', '2 天后'],
  ];
  const langs: Language[] = ['en', 'zh-cn'];
  for (const [minutes, ...expected] of cases) {
    deepEqual(langs.map((language) => formatRelativeTime(minutes * minute, language)), expected);
  }
});
