import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { batteryIcon, drivingWindow, formatCountdown, remainingPercent } from '../src/core/battery';

const short = { id: 'primary', label: '5h', usedPercent: 10 };
const long = { id: 'secondary', label: '7d', usedPercent: 80, windowSeconds: 604800 };

test('uses the single available window in every mode and chooses between two by mode', () => {
  for (const mode of ['tightest', 'short', 'long'] as const) equal(drivingWindow([short], mode), short);
  equal(drivingWindow([long, short], 'short'), short);
  equal(drivingWindow([short, long], 'long'), long);
  equal(drivingWindow([short, long], 'tightest'), long);
  equal(drivingWindow([{ ...short, usedPercent: 90 }, long], 'tightest')?.id, short.id);
});

test('rounds the used amount before subtraction, clamps it, and picks the exact glyph', () => {
  deepEqual([-9, 0, 2.5, 31.2, 99.7, 100, 129].map(remainingPercent), [100, 100, 97, 69, 0, 0, 0]);
  for (const remaining of [0, 1, 50, 98, 99, 100]) {
    equal(batteryIcon(remainingPercent(100 - remaining)), `ab-battery-${remaining}`);
  }
});

test('formats countdown by rounding down to the displayed unit', () => {
  const now = Date.UTC(2026, 11, 2);
  const cases: [number, string][] = [[9840.9,'6d20h'], [8640.9,'6d'], [133.9,'2h13m'], [120.9,'2h'], [45.9,'45m'], [0.9,'<1m']];
  for (const [minutes, text] of cases) equal(formatCountdown(now + minutes * 60_000, now), text);
  equal(formatCountdown(now, now), undefined);
  equal(formatCountdown(undefined, now), undefined);
});
