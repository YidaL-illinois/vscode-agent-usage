import { equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { redact, redactPath, redactText, SecretRedactor } from '../src/core/redact';

test('replaces a three-segment JWT', () => {
  equal(redact('返回 eyJfixture.cGF5bG9hZA.fake'), '返回 [REDACTED]');
  equal(redact('JWT eyJfixture.cGF5bG9hZA.'), 'JWT [REDACTED]');
});

test('replaces any non-whitespace bearer token', () => {
  equal(redact('Authorization: Bearer a+b.c/== 成功'), 'Authorization: Bearer [REDACTED] 成功');
});

test('replaces runs of at least 40 token-alphabet characters', () => {
  const short = 'a'.repeat(39);
  const long = `${short}-`;
  equal(redact(`${short} ${long} ${long}_`), `${short} [REDACTED] [REDACTED]`);
});

test('preserves ordinary Chinese logs and paths', () => {
  const message = 'Codex 启动：~/.codex/auth.json；HTTP 200，耗时 132 ms';
  equal(redact(message), message);
});

test('preserves package paths and redacts emails and quoted bearer tokens idempotently', () => {
  const paths = '~/work/pkg@1.2.3/auth.json ~/work/@scope/pkg/auth.json ~/.codex/auth.json';
  const expected = `${paths} [REDACTED] Bearer [REDACTED]`;
  equal(redact(`${paths} user@example.com Bearer a"b`), expected);
  equal(redact(expected), expected);
});

test('redacts UUIDs and international email local parts outside paths', () => {
  equal(redact('id 12345678-90ab-cdef-1234-123456789abc email 测试@example.test'), 'id [REDACTED] email [REDACTED]');
});

test('path redaction preserves the Appendix C ordinary paths', () => {
  for (const path of ['~/.codex', '~/.codex/auth.json', '~/work/pkg@1.2.3/auth.json', '~/work/@scope/pkg/auth.json']) {
    equal(redactPath(path), path);
    equal(redact(path), path);
  }
});

test('merges intersecting and adjacent matches regardless of registration order', () => {
  for (const values of [['acct-probe', 'probe-next'], ['probe-next', 'acct-probe']]) {
    const secrets = new SecretRedactor();
    for (const value of [...values, 'ababa', 'short', 'shorter']) secrets.register(value);
    equal(
      redact('acct-probe-next /abababa/ shorter=short "shortshort" acct-probe-next', secrets),
      '[REDACTED] /[REDACTED]/ [REDACTED]=[REDACTED] "[REDACTED]" [REDACTED]',
    );
    secrets.clear();
    equal(redact('acct-probe-next /abababa/', secrets), 'acct-probe-next /abababa/');
  }
});

test('Unicode email matching preserves trailing punctuation and masks an entire path segment', () => {
  for (const punctuation of [':1', ',', ';', '.', ')', ']', '"', "'"]) {
    equal(redact('Email <合成名@示例.test' + punctuation + '>'), 'Email <[REDACTED]' + punctuation + '>');
  }
  equal(redact('合成名@例2.测试; 𐐀@例子.𐐀𐐁.'), '[REDACTED]; [REDACTED].');
  equal(redact('local@域名.测1 local@域名.测 local@pkg..test'), 'local@域名.测1 local@域名.测 local@pkg..test');
  equal(redactPath('~/work/合成名@示例.test:1/auth.json'), '~/work/[REDACTED]/auth.json');
});

test('truncates on a UTF-8 character boundary and masks a registered value crossing the cutoff', () => {
  const secrets = new SecretRedactor();
  secrets.register('short-secret');
  const fill = '文 '.repeat(4095);
  equal(redact(fill + '💡' + '文'), fill + '💡…(truncated)');
  equal(redact(fill + ' short-secret', secrets), fill + ' [RE…(truncated)');
  equal(redact(fill + ' 合成名@示例.test'), fill + ' [RE…(truncated)');
});

function benchmark(run: () => void): void {
  const samples = Array.from({ length: 7 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  });
  samples.sort((a, b) => a - b);
  const median = samples[3];
  console.log(`Redaction median: ${median.toFixed(3)} ms`);
  ok(median < 200, `median ${median} ms exceeds 200 ms`);
}

test('redacts 100 KiB of multiline input with ten registered values within budget', () => {
  const secrets = new SecretRedactor();
  for (let i = 0; i < 10; i++) secrets.register(`acct-${i}-value`);
  const input = 'acct-0-value\n' + 'ok\n'.repeat(34129);
  equal(Buffer.byteLength(input), 102400);
  const expected = '[REDACTED]' + input.slice(12);
  equal(redact(input, secrets), expected.slice(0, 16384) + '…(truncated)');
  benchmark(() => equal(redactText(input, [secrets]), expected));
});

test('redacts a 16 KiB single field without whitespace within budget', () => {
  const input = 'v'.repeat(16384);
  benchmark(() => equal(redact(input), '[REDACTED]'));
});
