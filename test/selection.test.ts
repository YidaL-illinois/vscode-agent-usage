import { deepEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { resolveActive } from '../src/core/selection';

const registry = ['codex', 'other'] as const;
const detected = new Set(['codex'] as const);
const cases: Array<[string[], string[]]> = [
  [['auto'], ['codex']], [['other'], ['other']], [['unknown'], []], [[], []],
  [['other', 'auto'], ['codex']], [['other', 'codex', 'other', 'unknown'], ['codex', 'other']],
];
for (const [setting, expected] of cases) {
  test(`resolves selection ${JSON.stringify(setting)}`, () => {
    deepEqual(resolveActive(setting, registry, detected), expected);
  });
}
