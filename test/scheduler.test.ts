import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { clampIntervalMinutes, isDue, nextDelayMs } from '../src/core/scheduler';

const MINUTE_MS = 60_000;

test('uses the configured interval after success or a non-transient failure', () => {
  equal(nextDelayMs(5, 0, false), 5 * MINUTE_MS);
  equal(nextDelayMs(5, 3, false), 5 * MINUTE_MS);
});

test('backs off transient failures to 10, 20, 30 and 30 minutes at a five-minute interval', () => {
  const minutes = [1, 2, 3, 4, 1000].map((failures) => nextDelayMs(5, failures, true) / MINUTE_MS);
  deepEqual(minutes, [10, 20, 30, 30, 30]);
});

test('never shortens a 60-minute interval', () => {
  equal(nextDelayMs(60, 1, true), 60 * MINUTE_MS);
  equal(nextDelayMs(60, 10, true), 60 * MINUTE_MS);
});

test('clamps intervals and defaults invalid settings to five minutes', () => {
  equal(clampIntervalMinutes(-1), 1);
  equal(clampIntervalMinutes(61), 60);
  equal(clampIntervalMinutes(2.5), 2.5);
  equal(clampIntervalMinutes('10'), 5);
  equal(clampIntervalMinutes(undefined), 5);
  equal(clampIntervalMinutes(NaN), 5);
  equal(nextDelayMs(100, 0, false), 60 * MINUTE_MS);
});

test('is due if the deadline is unset, exactly now, or in the past', () => {
  equal(isDue(undefined, 100), true);
  equal(isDue(99, 100), true);
  equal(isDue(100, 100), true);
  equal(isDue(101, 100), false);
});
