import { deepEqual, equal } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parseAuthJson, parseCredentialsStore, readCredentials } from '../src/providers/codex/auth';
import { resolveCodexHome, tildify } from '../src/providers/codex/codexHome';

const ACCESS = 'fixture-access';
const ACCOUNT = 'fixture-account';
const payload = Buffer.from(JSON.stringify({
  'https://api.openai.com/auth': { chatgpt_account_id: ACCOUNT },
})).toString('base64url');
const idToken = `eyJhbGciOiJub25lIn0.${payload}.`;

function authFixture(accessToken: string): string {
  return JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: accessToken } });
}

async function temporaryHome(t: TestContext): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'codex-monitor-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

test('uses tokens.account_id before looking at id_token', () => {
  const result = parseAuthJson(JSON.stringify({ tokens: {
    access_token: ACCESS, account_id: 'fixture-direct-account', id_token: idToken,
  } }));
  deepEqual(result, { kind: 'ok', accessToken: ACCESS, accountId: 'fixture-direct-account' });
});

test('extracts the account ID from an ID-token payload without verifying the signature', () => {
  const result = parseAuthJson(JSON.stringify({ tokens: { access_token: ACCESS, id_token: idToken } }));
  deepEqual(result, { kind: 'ok', accessToken: ACCESS, accountId: ACCOUNT });
});

test('accepts an access token when id_token is missing or invalid', () => {
  for (const id of [undefined, 'fixture-not-a-jwt', 'eyJhbGciOiJub25lIn0.bm90LWpzb24.fake']) {
    const result = parseAuthJson(JSON.stringify({ tokens: { access_token: ACCESS, id_token: id } }));
    deepEqual(result, { kind: 'ok', accessToken: ACCESS });
  }
});

test('detects API-key mode case-insensitively even if an access token is present', () => {
  const result = parseAuthJson(JSON.stringify({ auth_mode: 'APIKey', tokens: { access_token: ACCESS } }));
  deepEqual(result, { kind: 'api_key' });
});

test('falls back to API-key mode only if the access token is empty', () => {
  const apiKey = 'fixture-api-key';
  deepEqual(parseAuthJson(JSON.stringify({ OPENAI_API_KEY: apiKey, tokens: { access_token: '' } })), { kind: 'api_key' });
  const withAccess = parseAuthJson(JSON.stringify({ OPENAI_API_KEY: apiKey, tokens: { access_token: ACCESS } }));
  deepEqual(withAccess, { kind: 'ok', accessToken: ACCESS });
});

test('reports empty tokens as not logged in', () => {
  equal(parseAuthJson('{"tokens":{"access_token":""},"OPENAI_API_KEY":null}').kind, 'not_logged_in');
  equal(parseAuthJson('{"tokens":{"access_token":"  "}}').kind, 'not_logged_in');
});

test('rejects malformed JSON and JSON values that are not objects', () => {
  for (const content of ['{', 'null', '[]', '"fixture"']) {
    equal(parseAuthJson(content).kind, 'corrupt');
  }
});

test('reads only uncommented TOML settings before the first table', () => {
  equal(parseCredentialsStore('cli_auth_credentials_store = "KeYrInG" # comment\n[table]\n'), 'keyring');
  equal(parseCredentialsStore("  cli_auth_credentials_store = 'AUTO'\n[[table]]"), 'auto');
  equal(parseCredentialsStore('  [table]\ncli_auth_credentials_store = "keyring"'), undefined);
  equal(parseCredentialsStore(' # cli_auth_credentials_store = "auto"'), undefined);
});

test('reports a missing auth file without an applicable store, including ENOTDIR', async (t) => {
  const home = await temporaryHome(t);
  const authPath = join(home, 'auth.json');
  deepEqual(await readCredentials(home), { kind: 'not_logged_in', detail: `未找到 ${authPath}` });
  await writeFile(join(home, 'config.toml'), '[table]\ncli_auth_credentials_store = "keyring"');
  equal((await readCredentials(home)).kind, 'not_logged_in');
  const notDirectory = join(home, 'config.toml');
  deepEqual(await readCredentials(notDirectory), {
    kind: 'not_logged_in', detail: `未找到 ${join(notDirectory, 'auth.json')}`,
  });
});

test('returns the intact missing path to the monitor', async () => {
  const directory = `.codex-monitor-test/${randomUUID()}`;
  const result = await readCredentials(join(homedir(), directory));
  equal(result.kind, 'not_logged_in');
  equal(result.detail, `未找到 ${join(homedir(), directory, 'auth.json')}`);
});

test('detects keyring and auto stores when the auth file is absent', async (t) => {
  const home = await temporaryHome(t);
  for (const store of ['keyring', 'auto']) {
    await writeFile(join(home, 'config.toml'), `cli_auth_credentials_store = "${store}"`);
    deepEqual(await readCredentials(home), { kind: 'keyring', store });
  }
});

test('rejects a directory at the auth file path', async (t) => {
  const home = await temporaryHome(t);
  await mkdir(join(home, 'auth.json'));
  deepEqual(await readCredentials(home), { kind: 'corrupt', detail: 'auth.json 不是普通文件' });
});

test('accepts a regular auth file at 1 MB and rejects a larger file', async (t) => {
  const home = await temporaryHome(t);
  const path = join(home, 'auth.json');
  const content = authFixture(ACCESS).padEnd(1024 * 1024);
  await writeFile(path, content);
  deepEqual(await readCredentials(home), { kind: 'ok', accessToken: ACCESS });
  await writeFile(path, `${content} `);
  deepEqual(await readCredentials(home), { kind: 'corrupt', detail: 'auth.json 超过 1 MB' });
});

test('reopens auth.json on every read and gives the file precedence over TOML', async (t) => {
  const home = await temporaryHome(t);
  const path = join(home, 'auth.json');
  await writeFile(join(home, 'config.toml'), 'cli_auth_credentials_store = "keyring"');
  await writeFile(path, authFixture(ACCESS));
  deepEqual(await readCredentials(home), { kind: 'ok', accessToken: ACCESS });
  const newToken = 'fixture-updated-access';
  await writeFile(path, authFixture(newToken));
  deepEqual(await readCredentials(home), { kind: 'ok', accessToken: newToken });
  await writeFile(path, '{');
  equal((await readCredentials(home)).kind, 'corrupt');
});

test('resolves the settings and environment precedence after trimming whitespace', () => {
  const home = resolve('fixture-home');
  const env = { CODEX_HOME: '  env-codex  ' };
  equal(resolveCodexHome('  settings-codex  ', env, home), resolve('settings-codex'));
  equal(resolveCodexHome('   ', env, home), resolve('env-codex'));
  equal(resolveCodexHome(undefined, { CODEX_HOME: '   ' }, home), join(home, '.codex'));
  equal(resolveCodexHome('', {}), join(homedir(), '.codex'));
});

test('expands ~ and ~/ without treating ~name as a home alias', () => {
  const home = resolve('fixture-home');
  equal(resolveCodexHome('~', {}, home), home);
  equal(resolveCodexHome('~/store', {}, home), join(home, 'store'));
  equal(resolveCodexHome('', { CODEX_HOME: '~/store' }, home), join(home, 'store'));
  equal(resolveCodexHome('~other/store', {}, home), resolve('~other/store'));
});

test('tildifies the home and its descendants only', () => {
  const home = resolve('fixture-home');
  equal(tildify(home, home), '~');
  equal(tildify(join(home, '.codex', 'auth.json'), home), '~/' + join('.codex', 'auth.json'));
  equal(tildify(`${home}-other/auth.json`, home), `${home}-other/auth.json`);
});
