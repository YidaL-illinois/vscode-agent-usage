import { deepEqual, equal, match, ok, rejects } from 'node:assert/strict';
import fs = require('node:fs/promises');
import { homedir, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import Module = require('node:module');
import { test, type TestContext } from 'node:test';
import { readCredentials, type CredentialResult } from '../src/providers/codex/auth';
import type { FetchOutcome } from '../src/providers/codex/usageClient';
import type { Memento } from 'vscode';

// Home display uses a literal ~/ prefix followed by native path separators.
function displayedHome(...segments: string[]): string {
  return '~/' + join(...segments);
}

const NOW = Date.UTC(2026, 11, 2, 12);
const MINUTE = 60_000;
const ACCESS = 'fixture-access';
const ACCOUNT = 'fixture-account';
const EMAIL = 'fixture@example.test';

class Signal<T = void> {
  readonly listeners = new Set<(event: T) => void>();
  subscribe = (listener: (event: T) => void) => {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  };
  emit(event: T): void {
    for (const listener of this.listeners) listener(event);
  }
}

class MarkdownString {
  constructor(readonly value: string) { host.record('markdown', value); }
}
class ThemeColor {
  constructor(readonly id: string) {}
}
class RelativePattern {
  constructor(readonly baseUri: { fsPath: string }, readonly pattern: string) {}
}
class FakeItem {
  #text = '';
  #name = '';
  #tooltip?: MarkdownString | string;
  #accessibilityInformation?: { label: string };
  get text() { return this.#text; }
  set text(value: string) { this.#text = value; this.record('status.text', value); }
  get name() { return this.#name; }
  set name(value: string) { this.#name = value; this.record('status.name', value); }
  get tooltip() { return this.#tooltip; }
  set tooltip(value: MarkdownString | string | undefined) {
    this.#tooltip = value;
    const text = typeof value === 'string' ? value : value?.value;
    if (text !== undefined) this.record('status.tooltip', text);
  }
  get accessibilityInformation() { return this.#accessibilityInformation; }
  set accessibilityInformation(value: { label: string } | undefined) {
    this.#accessibilityInformation = value;
    if (value) this.record('status.accessibilityInformation', value.label);
  }
  command?: string;
  color?: ThemeColor;
  visible = false;
  disposed = false;
  readonly backgroundColor = undefined;
  constructor(readonly priority: number, private readonly record: (sink: string, text: string) => void) {}
  show() { this.visible = true; }
  hide() { this.visible = false; }
  dispose() { this.disposed = true; this.hide(); }
}

function makeWatcher(pattern: RelativePattern) {
  const change = new Signal();
  const create = new Signal();
  const remove = new Signal();
  return {
    pattern, change, create, remove, disposed: false,
    onDidChange: change.subscribe,
    onDidCreate: create.subscribe,
    onDidDelete: remove.subscribe,
    dispose() { this.disposed = true; },
  };
}

type PickItem = { label: string; description?: string; detail?: string; kind?: number; id?: string; command?: string };
class FakePick {
  #items: PickItem[] = [];
  #selectedItems: PickItem[] = [];
  #activeItems: PickItem[] = [];
  constructor(private readonly record: (sink: string, text: string) => void) {}
  get items() { return this.#items; }
  set items(items: PickItem[]) { this.#items = items; this.recordItems(items); }
  get selectedItems() { return this.#selectedItems; }
  set selectedItems(items: PickItem[]) { this.#selectedItems = items; this.recordItems(items); }
  get activeItems() { return this.#activeItems; }
  set activeItems(items: PickItem[]) { this.#activeItems = items; this.recordItems(items); }
  private recordItems(items: readonly PickItem[]) {
    for (const item of items) {
      for (const key of ['label', 'description', 'detail'] as const) {
        if (item[key] !== undefined) this.record(`pick.${key}`, item[key]);
      }
    }
  }
  canSelectMany = false;
  accepted = new Signal();
  hidden = new Signal();
  onDidAccept = this.accepted.subscribe;
  onDidHide = this.hidden.subscribe;
  disposed = false;
  show() {}
  hide() { this.hidden.emit(); }
  dispose() { this.disposed = true; }
}

type Scope = 'globalValue' | 'workspaceValue' | 'workspaceFolderValue';
const scopes = ['globalValue', 'workspaceValue', 'workspaceFolderValue'] as const;
type ConfigValues = Record<string, Partial<Record<Scope, unknown>>>;

function makeHost(config: Record<string, unknown>, focused: boolean) {
  const configuration = new Signal<{ affectsConfiguration: (section: string) => boolean }>();
  const windowState = new Signal<{ focused: boolean }>();
  const watchers: ReturnType<typeof makeWatcher>[] = [];
  const commands = new Map<string, () => unknown>();
  const executed: string[] = [];
  const notifications: string[] = [];
  const errors: string[] = [];
  const clipboard = { value: '' };
  const logs: string[] = [];
  const sinkRecords: Array<{ sink: string; text: string }> = [];
  const record = (sink: string, text: string) => sinkRecords.push({ sink, text });
  const items = new Map<string, FakeItem>();
  const picks: FakePick[] = [];
  const old: ConfigValues = {};
  const migrated: ConfigValues = {};
  const beforeWrite = { check: (_key: string, _target: number) => {} };
  const updates: Array<[string, unknown, number, string | undefined]> = [];
  const workspaceFolders = [{ uri: { fsPath: '/folder' } }];
  const output = {
    disposed: false, show() {},
    dispose() { this.disposed = true; },
    info(text: string) { logs.push(text); record('log', text); },
    warn(text: string) { logs.push(text); record('log', text); },
  };
  const api = {
    window: {
      createOutputChannel: () => output,
      state: { focused },
      createStatusBarItem(id: string, align: number, priority: number) {
        equal(align, 2);
        const item = new FakeItem(priority, record);
        Object.defineProperty(item, 'backgroundColor', { writable: false });
        items.set(id, item);
        return item;
      },
      createQuickPick() {
        const pick = new FakePick(record);
        picks.push(pick);
        return pick;
      },
      onDidChangeWindowState: windowState.subscribe,
      showErrorMessage: async (text: string) => { errors.push(text); record('notice', text); },
      showInformationMessage: async (text: string) => { notifications.push(text); record('notice', text); },
    },
    workspace: {
      workspaceFolders,
      getConfiguration(section: string, uri?: {fsPath: string}) {
        const data = section === 'codexMonitor' ? old : migrated;
        return {
          get: (key: string) => config[key],
          inspect: (key: string) => data[key],
          update: async (key: string, value: unknown, target: number) => {
            beforeWrite.check(key, target);
            updates.push([key, value, target, uri?.fsPath]);
            (data[key] ??= {})[scopes[target - 1]] = value;
            config[key] = value;
          },
        };
      },
      onDidChangeConfiguration: configuration.subscribe,
      createFileSystemWatcher(pattern: RelativePattern) {
        const watcher = makeWatcher(pattern);
        watchers.push(watcher);
        return watcher;
      },
    },
    commands: {
      registerCommand(command: string, handler: () => unknown) {
        commands.set(command, handler);
        return { dispose: () => commands.delete(command) };
      },
      async executeCommand(command: string, ...args: string[]) {
        executed.push(command, ...args);
        return commands.get(command)?.();
      },
    },
    env: {
      language: 'en',
      clipboard: { writeText: async (text: string) => { clipboard.value = text; record('clipboard', text); } },
    },
    extensions: { getExtension: (_id: string) => undefined as object | undefined },
  };
  return {
    api, output, watchers, commands, executed, notifications, errors, clipboard, logs, sinkRecords, record, items, picks, old, migrated, updates, beforeWrite,
    configuration, windowState,
    configure(changes: Record<string, unknown>) {
      Object.assign(config, changes);
      configuration.emit({ affectsConfiguration: (section) => section === 'agentBattery' });
    },
    focus(value: boolean) {
      api.window.state = { focused: value };
      windowState.emit(api.window.state);
    },
    invoke(command: string): unknown {
      const handler = commands.get(`agentBattery.${command}`);
      ok(handler);
      return handler();
    },
  };
}

let host: ReturnType<typeof makeHost>;
const fakeVscode = {
  get window() { return host.api.window; },
  get workspace() { return host.api.workspace; },
  get commands() { return host.api.commands; },
  get env() { return host.api.env; },
  get extensions() { return host.api.extensions; },
  version: '1.85.2',
  StatusBarAlignment: { Right: 2 },
  QuickPickItemKind: { Separator: -1 },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  MarkdownString, ThemeColor, RelativePattern,
  Uri: { file: (fsPath: string) => ({ fsPath }) },
};

function load<T>(path: string): T {
  const loader = Module as typeof Module & { _load: (id: string, ...args: unknown[]) => unknown };
  const original = loader._load;
  loader._load = function (id, ...args) {
    return id === 'vscode' ? fakeVscode : original.call(this, id, ...args);
  };
  try {
    return require(path) as T;
  } finally {
    loader._load = original;
  }
}
const { OutputSink } = load<typeof import('../src/ui/outputSink')>('../src/ui/outputSink');
const { SecretRedactor } = require('../src/core/redact') as typeof import('../src/core/redact');
const { AgentBattery } = load<typeof import('../src/ui/agentBattery')>('../src/ui/agentBattery');
const { migrateSettings, migratedValue, notifyOldExtension } = load<typeof import('../src/migration')>('../src/migration');
const { createCodexProvider } = require('../src/providers/codex') as typeof import('../src/providers/codex');

function success(used = 2, limitReached = false, resetAt = NOW + 10 * MINUTE): FetchOutcome {
  return { ok: true, status: 200, ms: 8, body: {
    plan_type: 'plus', rate_limit: { primary_window: { used_percent: used, reset_at: resetAt }, limit_reached: limitReached },
  } };
}
function network(message = 'ETIMEDOUT'): FetchOutcome {
  return { ok: false, kind: 'network', message, ms: 8 };
}
function pendingUsage() {
  let resolve!: (outcome: FetchOutcome) => void;
  const promise = new Promise<FetchOutcome>((finish) => { resolve = finish; });
  return { promise, resolve };
}
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function fixture(t: TestContext, config: Record<string, unknown> = {}, focused = true) {
  host = makeHost(config, focused);
  let credentials: CredentialResult = { kind: 'ok', accessToken: ACCESS, accountId: ACCOUNT };
  let outcome: FetchOutcome | Promise<FetchOutcome> = success();
  const homes: string[] = [];
  const requests: AbortSignal[] = [];
  const userAgents: string[] = [];
  let exists = true;
  const provider = createCodexProvider(async (home) => {
    homes.push(home);
    return credentials;
  }, async (_credential, { signal, userAgent }) => {
    if (!signal || signal.aborted) return network('已取消');
    requests.push(signal);
    userAgents.push(userAgent);
    return outcome;
  });
  const detect = t.mock.method(provider, 'detect', async () => exists);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: NOW });
  const battery = new AgentBattery('0.3.0', host.output as unknown as import('vscode').LogOutputChannel, [provider]);
  t.after(() => battery.dispose());
  return {
    ...host, battery, homes, requests, userAgents, detect,
    setExists(value: boolean) { exists = value; },
    setCredentials(value: CredentialResult) { credentials = value; },
    setOutcome(value: FetchOutcome | Promise<FetchOutcome>) { outcome = value; },
    main: () => host.items.get('agentBattery.codex')!,
    countdown: () => host.items.get('agentBattery.codex.countdown')!,
    async start() { await battery.start(); await settle(); },
    async refresh() { await host.invoke('refresh'); },
    async debug() {
      await host.invoke('copyDebugInfo');
      return JSON.parse(host.clipboard.value);
    },
  };
}

test('auto detects signed-in Codex on startup and rechecks on global refresh and focus', async (t) => {
  const f = fixture(t, {}, false);
  f.setExists(false);
  await f.start();
  equal(f.items.has('agentBattery.codex'), false);
  equal(f.items.get('agentBattery.placeholder')?.text, '$(plug) Agent Battery');
  equal(f.watchers.length, 0);
  equal(f.requests.length, 0);
  f.setExists(true);
  await f.refresh();
  equal(f.items.get('agentBattery.placeholder')?.disposed, true);
  equal(f.main().text, '$(ab-agent-codex) $(ab-battery-98)');
  equal(f.requests.length, 1);
  deepEqual(f.userAgents, ['my-codex-monitor/0.3.0 (vscode 1.85.2)']);
  f.setExists(false);
  f.focus(true);
  await settle();
  equal(f.main().disposed, true);
  equal(f.countdown().disposed, true);
  equal(f.requests.length, 1);
});

test('removing an agent aborts the in-flight request and disables reads, requests and watches', async (t) => {
  const f = fixture(t, { agents: ['codex'] });
  const pending = pendingUsage();
  f.setOutcome(pending.promise);
  await f.start();
  equal(f.main().text, '$(ab-agent-codex) $(sync~spin)');
  equal(f.requests.length, 1);
  const count = f.homes.length;
  f.configure({ agents: [] });
  equal(f.main().disposed, true);
  equal(f.countdown().disposed, true);
  equal(f.watchers[0].disposed, true);
  equal(f.requests[0].aborted, true);
  equal(f.items.get('agentBattery.placeholder')?.command, 'agentBattery.selectAgents');
  pending.resolve(success());
  await settle();
  await f.refresh();
  t.mock.timers.tick(30 * MINUTE);
  await settle();
  equal(f.homes.length, count);
  equal(f.requests.length, 1);
});

test('empty selection never reads credentials and ignores an unknown ID with one warning', async (t) => {
  const f = fixture(t, { agents: [] });
  await f.start();
  equal(f.items.size, 1);
  equal(f.homes.length, 0);
  f.configure({ agents: ['unknown'] });
  await f.refresh();
  await f.refresh();
  equal(f.homes.length, 0);
  equal(f.logs.filter((line) => line.includes('Unknown agent ID')).length, 1);
});

test('explicit selection displays credential errors without contacting the usage service', async (t) => {
  const f = fixture(t, { agents: ['codex'] });
  f.setCredentials({ kind: 'keyring', store: 'auto' });
  await f.start();
  equal(f.main().text, '$(ab-agent-codex) $(key)');
  equal(f.requests.length, 0);
  for (const [result, icon] of [
    [{ kind: 'api_key' }, 'circle-slash'], [{ kind: 'not_logged_in', detail: 'missing' }, 'account'],
    [{ kind: 'corrupt', detail: 'malformed' }, 'account'],
  ] as const) {
    f.setCredentials(result);
    await f.refresh();
    equal(f.main().text, `$(ab-agent-codex) $(${icon})`);
  }
  equal(f.requests.length, 0);
});

test('switching accounts on the first failed request discards the previous snapshot and its fields', async (t) => {
  const f = fixture(t, { agents: ['codex'] });
  await f.start();
  ok((await f.debug()).providers.codex.snapshot);
  f.setOutcome(network());
  await f.refresh();
  equal(f.countdown().text, '$(history)');
  const accountB = 'fixture-second';
  f.setCredentials({ kind: 'ok', accessToken: ACCESS, accountId: accountB });
  f.setOutcome(network(accountB));
  await f.refresh();
  equal(f.main().text, '$(ab-agent-codex) $(cloud-offline)');
  equal(f.countdown().visible, false);
  const debug = (await f.debug()).providers.codex;
  equal(debug.snapshot, null);
  equal(debug.responseFields, null);
  equal(debug.lastError.message, '[REDACTED]');
  for (const secret of [ACCOUNT, accountB]) equal(f.clipboard.value.includes(secret), false);
});

test('main and countdown have adjacent priorities, shared tooltip, and only the main item gets a theme color', async (t) => {
  const f = fixture(t, { display: 'batteryCountdown' });
  f.setOutcome(success(80));
  await f.start();
  equal(f.main().priority, f.countdown().priority + 1);
  equal(f.main().priority, 10000);
  equal(f.main().command, 'agentBattery.showDetails');
  equal(f.countdown().command, 'agentBattery.showDetails');
  equal(f.main().tooltip, f.countdown().tooltip);
  equal(f.main().color?.id, 'agentBattery.warningForeground');
  equal(f.countdown().color, undefined);
  equal(f.countdown().visible, true);
  f.setOutcome(success(95));
  await f.refresh();
  equal(f.main().color?.id, 'agentBattery.criticalForeground');
  equal(f.countdown().color, undefined);
  equal(f.main().backgroundColor, undefined);
  equal(f.countdown().backgroundColor, undefined);
  f.configure({ display: 'battery' });
  equal(f.countdown().visible, false);
});

test('battery mode redraws recovery each minute, pauses on blur and stops on recovery', async (t) => {
  const f = fixture(t, { refreshIntervalMinutes: 60 });
  const tick = t.mock.method(globalThis, 'setInterval');
  const clear = t.mock.method(globalThis, 'clearInterval');
  f.setOutcome(success(100, true));
  await f.start();
  equal(f.countdown().text, '10m');
  t.mock.timers.tick(MINUTE);
  equal(f.countdown().text, '9m');
  equal(f.requests.length, 1);
  f.focus(false);
  t.mock.timers.tick(MINUTE);
  equal(f.countdown().text, '9m');
  f.focus(true);
  await settle();
  equal(f.countdown().text, '8m');
  equal(f.requests.length, 1);
  f.setOutcome(success());
  await f.refresh();
  equal(f.countdown().visible, false);
  equal(f.main().color, undefined);
  const tooltip = f.main().tooltip;
  t.mock.timers.tick(2 * MINUTE);
  equal(f.main().tooltip, tooltip);
  equal(f.requests.length, 2);
  ok(tick.mock.calls.some(({ arguments: args }) => args[1] === MINUTE));
  ok(clear.mock.calls.some(({ arguments: args }) => args[0] !== undefined));
});

test('logs and debug info redact fixture account data, token and email, and whitelist response field names', async (t) => {
  const f = fixture(t, { 'codex.home': '~/monitor-fixture', language: 'zh-cn' });
  f.setOutcome({ ok: true, status: 200, ms: 8, body: {
    plan_type: `Bearer ${ACCESS}`, [EMAIL]: {}, rate_limit: {
      [ACCOUNT]: true, primary_window: {used_percent: 12}, 'not valid': true,
    },
  } });
  await f.start();
  f.setOutcome(network(`Bearer ${ACCESS} ${ACCOUNT} ${EMAIL}`));
  await f.refresh();
  const info = (await f.debug()).providers.codex;
  equal(info.codexHome, '~/monitor-fixture');
  equal(info.lastReason, '手动');
  equal(info.snapshot.plan, '其他');
  deepEqual(info.responseFields, ['plan_type', 'rate_limit', 'rate_limit.primary_window', '<其他 3 个键>']);
  equal(info.lastError.message, 'Bearer [REDACTED] [REDACTED] [REDACTED]');
  for (const secret of [ACCESS, ACCOUNT, EMAIL]) {
    equal(f.clipboard.value.includes(secret), false);
    equal(f.logs.some((line) => line.includes(secret)), false);
    equal((f.main().tooltip as MarkdownString).value.includes(secret), false);
  }
  match(f.logs.at(-1) ?? '', /^\[codex\]/);
});

test('refresh deduplicates concurrent commands and retains stale data only for two transient failures', async (t) => {
  const f = fixture(t);
  await f.start();
  const pending = pendingUsage();
  f.setOutcome(pending.promise);
  const commands = [f.invoke('refresh'), f.invoke('refresh'), f.invoke('refresh')];
  equal(commands[0], commands[1]);
  equal(commands[0], commands[2]);
  await settle();
  equal(f.requests.length, 2);
  equal(f.main().text, '$(ab-agent-codex) $(sync~spin)');
  pending.resolve(network());
  await Promise.all(commands);
  equal(f.countdown().text, '$(history)');
  f.setOutcome(network());
  await f.refresh();
  equal(f.countdown().text, '$(history)');
  await f.refresh();
  equal(f.countdown().visible, false);
  equal(f.main().text, '$(ab-agent-codex) $(cloud-offline)');
});

test('uses transient backoff, reschedules from last attempt and returns to base delay for 401', async (t) => {
  const f = fixture(t, { agents: ['codex'], pauseWhenUnfocused: false }, false);
  f.setOutcome(network());
  await f.start();
  t.mock.timers.tick(10 * MINUTE - 1);
  await settle();
  equal(f.requests.length, 1);
  t.mock.timers.tick(1);
  await settle();
  equal(f.requests.length, 2);
  t.mock.timers.tick(MINUTE);
  f.configure({ refreshIntervalMinutes: 2 });
  f.setOutcome({ ok: false, kind: 'auth', status: 401, message: 'HTTP 401', ms: 8 });
  t.mock.timers.tick(MINUTE);
  await settle();
  equal(f.requests.length, 3);
  equal(f.main().text, '$(ab-agent-codex) $(warning)');
  f.setOutcome(success());
  t.mock.timers.tick(2 * MINUTE);
  await settle();
  equal(f.requests.length, 4);
  equal((await f.debug()).providers.codex.lastError, null);
});

test('debounces watcher notifications, queues a single follow-up, and cancels retries on dispose', async (t) => {
  const f = fixture(t, { 'codex.home': '~/first' });
  const initial = pendingUsage();
  f.setOutcome(initial.promise);
  await f.start();
  const watcher = f.watchers[0];
  watcher.change.emit();
  t.mock.timers.tick(2000);
  equal(f.requests.length, 1);
  watcher.create.emit();
  f.setOutcome(success());
  initial.resolve(network());
  await settle();
  equal(f.requests.length, 2);
  t.mock.timers.tick(2000);
  await settle();
  equal(f.requests.length, 2);
  f.configure({ 'codex.home': '~/second' });
  await settle();
  equal(watcher.disposed, true);
  equal(f.watchers[1].pattern.baseUri.fsPath, join(homedir(), 'second'));
  f.watchers[1].remove.emit();
  const tooltip = f.main().tooltip;
  f.battery.dispose();
  t.mock.timers.tick(10 * MINUTE);
  await settle();
  equal(f.requests.length, 3);
  equal(f.main().tooltip, tooltip);
  equal(f.commands.size, 0);
  equal(f.configuration.listeners.size, 0);
  equal(f.windowState.listeners.size, 0);
  equal(f.output.disposed, true);
});

test('details shows precise quota and actions, and choosing Agents writes to global settings', async (t) => {
  const f = fixture(t);
  await f.start();
  f.invoke('showDetails');
  const details = f.picks[0];
  equal(details.canSelectMany, false);
  deepEqual(details.items.map((item) => item.label),
    ['Codex', '5h  98% left', '$(refresh) Refresh', '$(checklist) Choose Agents…', '$(gear) Open Settings']);
  equal(details.items[0].kind, -1);
  details.selectedItems = [details.items[3]];
  details.accepted.emit();
  await settle();
  equal(details.disposed, true);
  const choose = f.picks[1];
  equal(choose.canSelectMany, true);
  equal(choose.items[1].description, 'Signed in');
  deepEqual(choose.selectedItems.map(({ id }) => id), ['auto']);
  choose.selectedItems = choose.items;
  choose.accepted.emit();
  deepEqual(f.updates.at(-1), ['agents', ['auto'], 1, undefined]);
  await f.invoke('selectAgents');
  f.picks[2].selectedItems = [];
  f.picks[2].accepted.emit();
  deepEqual(f.updates.at(-1), ['agents', [], 1, undefined]);
});

test('migrates six keys, ignores displayMode, and maps each countdown option', () => {
  for (const [source, target, value] of [
    ['refreshIntervalMinutes', 'refreshIntervalMinutes', 3], ['warningThreshold', 'warningThreshold', 80],
    ['criticalThreshold', 'criticalThreshold', 95], ['pauseWhenUnfocused', 'pauseWhenUnfocused', false],
    ['codexHome', 'codex.home', '~/alternate'],
  ] as const) deepEqual(migratedValue(source, value), { key: target, value });
  equal(migratedValue('displayMode', 'used'), undefined);
  equal(migratedValue('showResetCountdown', undefined), undefined);
  for (const [value, target] of [['off', 'battery'], ['first', 'batteryCountdown'], ['all', 'batteryCountdown']]) {
    deepEqual(migratedValue('showResetCountdown', value), { key: 'display', value: target });
  }
});

test('migration marks each scope, skips folder values, preserves new values and old keys', async () => {
  host = makeHost({}, true);
  host.old.refreshIntervalMinutes = { globalValue: 22, workspaceValue: 23, workspaceFolderValue: 24 };
  host.old.showResetCountdown = { globalValue: 'off', workspaceValue: 'all' };
  host.old.displayMode = { globalValue: 'remaining' };
  host.migrated.refreshIntervalMinutes = { workspaceValue: 2 };
  const values = new Map<string, unknown>();
  const state = { keys: () => [...values.keys()], get: values.get.bind(values), update: async (key: string, value: unknown) => { values.set(key, value); } } as Memento;
  const output = host.output as unknown as import('vscode').LogOutputChannel;
  const workspaceValues = new Map<string, unknown>();
  const workspaceState = { ...state, get: workspaceValues.get.bind(workspaceValues), update: async (key: string, value: unknown) => { workspaceValues.set(key, value); } } as Memento;
  const context = { globalState: state, workspaceState };
  await migrateSettings(context, output);
  deepEqual(host.updates, [
    ['refreshIntervalMinutes', 22, 1, undefined], ['display', 'battery', 1, undefined],
    ['display', 'batteryCountdown', 2, undefined],
  ]);
  equal(host.migrated.refreshIntervalMinutes.workspaceValue, 2);
  host.old.refreshIntervalMinutes.workspaceValue = 30;
  await migrateSettings(context, output);
  equal(host.updates.length, 3);
  equal(host.logs.length, 3);
  ok(host.logs.some(line => line.includes('Folder scope, skipped: codexMonitor.refreshIntervalMinutes')));
  equal(values.get('agentBattery.migratedV03.global'), true);
  equal(workspaceValues.get('agentBattery.migratedV03.workspace'), true);
  equal(host.old.showResetCountdown.workspaceValue, 'all');
  workspaceValues.clear();
  await migrateSettings(context, output);
  equal(host.logs.length, 5);
  equal(host.updates.length, 3);
  equal(host.logs[0].includes('24'), false);
  host.api.extensions.getExtension = () => ({});
  await notifyOldExtension(state);
  await notifyOldExtension(state);
  equal(host.notifications.length, 1);
});

test('manual refresh follows a newer selection check triggered while detection is pending', async (t) => {
  const f = fixture(t, { agents: ['codex'] }, false);
  await f.start();
  const manual = f.refresh();
  f.focus(true);
  await manual;
  await settle();
  equal(f.requests.length, 2);
});

test('production detection only stats auth.json and explicit inactive agents do no IO', async (t) => {
  let regularFile = false;
  const stat = t.mock.method(fs, 'stat', async () => ({ isFile: () => regularFile }));
  const body = t.mock.fn(async () => ({ bytesRead: 0 }));
  const open = t.mock.method(fs, 'open', async () => ({
    stat: async () => ({ isFile: () => true, size: 0 }), read: body, close: async () => {},
  }));
  const readFile = t.mock.method(fs, 'readFile', async () => '');
  const request = t.mock.fn(async () => success());
  const provider = createCodexProvider(undefined, request);
  host = makeHost({ agents: [], 'codex.home': '/fixture' }, true);
  const app = new AgentBattery('review', host.output as unknown as import('vscode').LogOutputChannel, [provider]);
  t.after(() => app.dispose());
  await app.start();
  await host.invoke('refresh');
  host.focus(false);
  host.focus(true);
  await settle();
  equal(stat.mock.callCount(), 0);
  regularFile = true;
  await host.invoke('selectAgents');
  equal(host.picks[0].items[1].description, 'Signed in');
  equal(stat.mock.callCount(), 1);
  regularFile = false;
  host.configure({ agents: ['auto'] });
  await settle();
  equal(stat.mock.callCount(), 2);
  for (const call of stat.mock.calls) equal(call.arguments[0], resolve('/fixture', 'auth.json'));
  equal(open.mock.callCount(), 0);
  equal(body.mock.callCount(), 0);
  equal(readFile.mock.callCount(), 0);
  equal(request.mock.callCount(), 0);
  equal(host.watchers.length, 0);
});

test('expired detection cannot activate an agent after explicit deselection', async (t) => {
  const f = fixture(t);
  let finish!: (exists: boolean) => void;
  f.detect.mock.mockImplementation(() => new Promise<boolean>(resolve => { finish = resolve; }));
  const startup = f.start();
  f.configure({ agents: [] });
  finish(true);
  await startup;
  equal(f.detect.mock.callCount(), 1);
  equal(f.homes.length, 0);
  equal(f.requests.length, 0);
  equal(f.watchers.length, 0);
});

test('auto deletion rechecks metadata before any further credential read', async (t) => {
  const f = fixture(t);
  await f.start();
  f.setExists(false);
  f.watchers[0].remove.emit();
  t.mock.timers.tick(1999);
  equal(f.detect.mock.callCount(), 1);
  t.mock.timers.tick(1);
  await settle();
  equal(f.detect.mock.callCount(), 2);
  equal(f.main().disposed, true);
  equal(f.countdown().disposed, true);
  equal(f.watchers[0].disposed, true);
  t.mock.timers.tick(30 * MINUTE);
  await settle();
  equal(f.homes.length, 1);
  equal(f.requests.length, 1);
});

test('private path segments and known short account IDs are masked in logs and debug', async (t) => {
  const segments = ['id-12345678-90ab-cdef-1234-123456789abc', '测试@example.test', 'a'.repeat(24), ACCOUNT];
  const f = fixture(t, { 'codex.home': '~/.codex/' + segments.join('/') });
  await f.start();
  const debug = await f.debug();
  equal(debug.providers.codex.codexHome, displayedHome('.codex', ...segments.map(() => '[REDACTED]')));
  for (const segment of segments) {
    equal(f.logs.filter(line => line.includes(segment)).length, 0);
    equal(f.clipboard.value.includes(segment), false);
  }
});

test('Unicode email path and overlapping credentials are fully redacted in logs and debug', async (t) => {
  const f = fixture(t, {
    agents: ['codex'], language: 'en', 'codex.home': '~/.codex/合成名@示例.test:1/acct-probe-next',
  });
  f.setCredentials({ kind: 'ok', accessToken: 'acct-probe', accountId: 'probe-next' });
  await f.start();
  const path = displayedHome('.codex', '[REDACTED]', '[REDACTED]');
  equal((await f.debug()).providers.codex.codexHome, path);
  equal(f.logs.find(line => line.startsWith('[codex] Started ')), `[codex] Started agent-battery 0.3.0 · ${path}`);
});

test('log messages and individual debug strings are capped at 16 KiB after redaction', async (t) => {
  const path = '~/workspace/' + 'a b '.repeat(5000);
  const f = fixture(t, { agents: ['codex'], language: 'en', 'codex.home': path });
  await f.start();
  const info = await f.debug();
  const expectedPath = displayedHome('workspace', 'a b '.repeat(5000));
  equal(info.providers.codex.codexHome, expectedPath.slice(0, 16 * 1024) + '…(truncated)');
  const log = '[codex] Started agent-battery 0.3.0 · ' + expectedPath;
  // The middle dot in the log prefix takes two UTF-8 bytes.
  equal(f.logs.find(line => line.startsWith('[codex] Started ')), log.slice(0, 16383) + '…(truncated)');
});

test('open details follows account failures, language and membership until hidden', async (t) => {
  const f = fixture(t, { agents: ['codex'] });
  await f.start();
  f.invoke('showDetails');
  const pick = f.picks[0];
  const count = (text: string) => pick.items.filter(item => item.label.includes(text)).length;
  equal(count('98%'), 1);
  pick.activeItems = [pick.items.find(item => item.command === 'agentBattery.refresh')!];
  f.setCredentials({ kind: 'ok', accessToken: ACCESS, accountId: 'second-account' });
  f.setOutcome(network());
  await f.refresh();
  equal(count('98%'), 0);
  equal(count('Network error'), 1);
  f.configure({ language: 'zh-cn' });
  equal(count('网络错误'), 1);
  equal(pick.activeItems[0].label, '$(refresh) 立即刷新');
  f.configure({ agents: [] });
  equal(count('Codex'), 0);
  equal(pick.items.length, 3);
  equal(f.picks.length, 1);
  pick.hide();
  const items = pick.items;
  f.configure({ language: 'en' });
  equal(pick.items, items);
});

test('relogin hint counts consecutive auth failures independently', async (t) => {
  const f = fixture(t);
  await f.start();
  f.setOutcome(network());
  await f.refresh();
  await f.refresh();
  f.setOutcome({ ok: false, kind: 'auth', status: 401, message: 'HTTP 401', ms: 2 });
  const hinted = () => (f.main().tooltip as MarkdownString).value.includes('Try signing in again.');
  await f.refresh();
  equal(hinted(), false);
  await f.refresh();
  equal(hinted(), false);
  await f.refresh();
  equal(hinted(), true);
  equal(f.requests.length, 6);
});

test('no-plan title, one minute label and debug error follow language', async (t) => {
  const f = fixture(t, { agents: ['codex'], language: 'zh-cn' });
  f.setOutcome({ ok: true, status: 200, ms: 1, body: { rate_limit: { primary_window: { used_percent: 2, limit_window_seconds: 60 } } } });
  await f.start();
  equal((f.main().tooltip as MarkdownString).value.split('\n')[0], '**Codex 用量**');
  f.configure({ language: 'en' });
  match((f.main().tooltip as MarkdownString).value, /\| 1 minute \|/);
  f.setCredentials({ kind: 'corrupt', detail: 'auth.json 不是合法的 JSON' });
  await f.refresh();
  equal((await f.debug()).providers.codex.lastError.message, 'auth.json is not valid JSON');
});

test('blurred events merge with overdue refresh; in-flight events refresh immediately once', async (t) => {
  const f = fixture(t);
  await f.start();
  f.focus(false);
  f.watchers[0].change.emit();
  f.watchers[0].create.emit();
  t.mock.timers.tick(6 * MINUTE);
  await settle();
  equal(f.requests.length, 1);
  const flight = pendingUsage();
  f.setOutcome(flight.promise);
  f.focus(true);
  await settle();
  equal(f.requests.length, 2);
  f.watchers[0].change.emit();
  f.watchers[0].change.emit();
  f.setOutcome(success());
  flight.resolve(success());
  await settle();
  equal(f.requests.length, 3);
  t.mock.timers.tick(2000);
  await settle();
  equal(f.requests.length, 3);
});

test('empty startup and clipboard failure each log once', async (t) => {
  const f = fixture(t, { agents: [] });
  await f.start();
  equal(f.logs.length, 1);
  match(f.logs[0], /0\.3\.0.*\[\]/);
  f.api.env.clipboard.writeText = async () => { throw Object.assign(new Error(ACCESS), { code: 'EACCES' }); };
  await f.invoke('copyDebugInfo');
  equal(f.logs.length, 2);
  match(f.logs[1], /clipboard: EACCES/);
  equal(f.logs[1].includes(ACCESS), false);
  equal(f.errors.length, 1);
});

test('activation marks before writes and isolates failed keys and old extension notice', async () => {
  host = makeHost({ agents: [] }, true);
  host.old.refreshIntervalMinutes = { globalValue: 13 };
  host.old.warningThreshold = { globalValue: 73, workspaceValue: 81 };
  host.api.extensions.getExtension = () => ({});
  function memento() {
    const values = new Map<string, unknown>();
    return { get: (key: string) => values.get(key), update: async (key: string, value: unknown) => { values.set(key, value); } };
  }
  const globalState = memento(), workspaceState = memento();
  const subscriptions: { dispose(): void }[] = [];
  const context = { globalState, workspaceState, extension: { packageJSON: { version: '0.3.0' } }, subscriptions };
  const marked: boolean[] = [];
  host.beforeWrite.check = (key, target) => {
    marked.push(target === 1 ? globalState.get('agentBattery.migratedV03.global') === true
      : workspaceState.get('agentBattery.migratedV03.workspace') === true);
    if (key === 'refreshIntervalMinutes') throw new Error(ACCESS);
  };
  const { activate } = load<typeof import('../src/extension')>('../src/extension');
  try {
    await activate(context as unknown as import('vscode').ExtensionContext);
    deepEqual(marked, [true, true, true]);
    deepEqual(host.updates, [['warningThreshold', 73, 1, undefined], ['warningThreshold', 81, 2, undefined]]);
    equal(host.logs.filter(line => line.includes('Could not migrate refreshIntervalMinutes')).length, 1);
    equal(host.logs.filter(line => line.includes(ACCESS)).length, 0);
    equal(host.notifications.length, 1);
    equal(globalState.get('agentBattery.oldExtensionNotified'), true);
  } finally {
    for (const entry of subscriptions) entry.dispose();
  }
});

test('a global marker failure leaves workspace migration and the old extension notice independent', async () => {
  host = makeHost({ agents: [] }, true);
  host.api.extensions.getExtension = () => ({});
  host.old.warningThreshold = { globalValue: 70, workspaceValue: 75 };
  const subscriptions: { dispose(): void }[] = [];
  const globalState = {
    get: () => false,
    update: async (key: string) => {
      if (key === 'agentBattery.migratedV03.global') throw new Error(ACCESS);
    },
  };
  const context = { globalState, workspaceState: globalState, subscriptions, extension: { packageJSON: { version: '0.3.0' } } };
  const { activate } = load<typeof import('../src/extension')>('../src/extension');
  try {
    await activate(context as unknown as import('vscode').ExtensionContext);
    equal(host.notifications.length, 1);
    deepEqual(host.updates, [['warningThreshold', 75, 2, undefined]]);
    equal(host.logs.filter(line => line.includes(ACCESS)).length, 0);
  } finally {
    for (const entry of subscriptions) entry.dispose();
  }
});

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function temporaryCodexHome(t: TestContext) {
  const home = await fs.mkdtemp(join(tmpdir(), 'agent-battery-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  return home;
}

for (const checkpoint of ['open', 'missing file', 'first read'] as const) {
  test(`deselection during credential IO: ${checkpoint}`, async t => {
    const home = await temporaryCodexHome(t);
    const auth = join(home, 'auth.json');
    await fs.writeFile(join(home, 'config.toml'), 'cli_auth_credentials_store = "keyring"');
    if (checkpoint !== 'missing file') await fs.writeFile(auth, JSON.stringify({ tokens: { access_token: ACCESS } }));

    const arrived = gate(), resume = gate();
    const originalOpen = fs.open;
    const config = t.mock.method(fs, 'readFile');
    let stats = 0, reads = 0, closes = 0;
    const open = t.mock.method(fs, 'open', async (file: string, flags: number) => {
      equal(file, auth);
      let handle: fs.FileHandle;
      try {
        handle = await originalOpen(file, flags);
      } catch (error) {
        arrived.release();
        await resume.promise;
        throw error;
      }
      if (checkpoint === 'open') {
        arrived.release();
        await resume.promise;
      }
      return {
        stat: () => { stats++; return handle.stat(); },
        async read(buffer: Buffer, offset: number, length: number, position: null) {
          reads++;
          const result = await handle.read(buffer, offset, length, position);
          if (checkpoint === 'first read' && reads === 1) {
            arrived.release();
            await resume.promise;
          }
          return result;
        },
        async close() { closes++; await handle.close(); },
      };
    });
    const request = t.mock.fn(async () => success());
    const provider = createCodexProvider(undefined, request);
    const fetch = t.mock.method(provider, 'fetch');
    host = makeHost({ agents: ['codex'], 'codex.home': home }, true);
    const app = new AgentBattery('0.3.0', host.output as unknown as import('vscode').LogOutputChannel, [provider]);
    t.after(() => app.dispose());
    await app.start();
    await arrived.promise;
    host.configure({ agents: [] });
    equal(fetch.mock.calls[0].arguments[1].aborted, true);
    resume.release();
    await fetch.mock.calls[0].result;
    equal(open.mock.callCount(), 1);
    equal(stats, checkpoint === 'first read' ? 1 : 0);
    equal(reads, checkpoint === 'first read' ? 1 : 0);
    equal(config.mock.callCount(), 0);
    equal(closes, checkpoint === 'missing file' ? 0 : 1);
    equal(request.mock.callCount(), 0);
  });
}

test('registers header secrets before HTTP returns and retains prior account masks', async t => {
  const oldId = 'acct-alpha', newId = 'acct-beta';
  const f = fixture(t, { agents: ['codex'], 'codex.home': `~/.codex/${oldId}/${ACCESS}/${newId}` });
  f.setCredentials({ kind: 'ok', accessToken: ACCESS, accountId: oldId });
  const first = pendingUsage();
  f.setOutcome(first.promise);
  await f.start();
  equal(f.requests.length, 1);
  const early = (await f.debug()).providers.codex;
  equal(early.snapshot, null);
  equal(early.codexHome, displayedHome('.codex', '[REDACTED]', '[REDACTED]', newId));
  for (const secret of [oldId, ACCESS]) equal(f.clipboard.value.split(secret).length - 1, 0);
  first.resolve(success());
  await settle();

  for (const secret of [oldId, ACCESS]) equal(f.logs.filter(line => line.includes(secret)).length, 0);
  const earlierLogs = f.logs.length;
  const second = pendingUsage();
  f.setCredentials({ kind: 'ok', accessToken: ACCESS, accountId: newId });
  f.setOutcome(second.promise);
  const refresh = f.refresh();
  await settle();
  equal(f.requests.length, 2);
  const debug = await f.debug();
  equal(debug.providers.codex.codexHome, displayedHome('.codex', '[REDACTED]', '[REDACTED]', '[REDACTED]'));
  for (const secret of [oldId, ACCESS, newId]) equal(f.clipboard.value.split(secret).length - 1, 0);
  second.resolve(success());
  await refresh;
  for (const secret of [oldId, ACCESS, newId]) {
    equal(f.logs.slice(earlierLogs).filter(line => line.includes(secret)).length, 0);
  }
});

test('create while delete stat is pending invalidates its missing-file result', async t => {
  const home = await temporaryCodexHome(t);
  const auth = join(home, 'auth.json');
  const contents = JSON.stringify({ tokens: { access_token: ACCESS, account_id: ACCOUNT } });
  await fs.writeFile(auth, contents);
  const sampled = gate(), releaseStat = gate();
  const originalStat = fs.stat;
  const stat = t.mock.method(fs, 'stat', async (file: string) => {
    equal(file, auth);
    try {
      return await originalStat(file);
    } catch (error) {
      sampled.release();
      await releaseStat.promise;
      throw error;
    }
  });
  const config = t.mock.method(fs, 'readFile');
  const first = gate(), second = gate();
  const arrivals = [first, second];
  const requests = t.mock.fn(async () => {
    arrivals.shift()?.release();
    return success();
  });
  const provider = createCodexProvider(undefined, requests);
  host = makeHost({ agents: ['auto'], 'codex.home': home }, true);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: NOW });
  const app = new AgentBattery('0.3.0', host.output as unknown as import('vscode').LogOutputChannel, [provider]);
  t.after(() => app.dispose());
  await app.start();
  await first.promise;
  await settle();
  const watcher = host.watchers[0];
  const main = host.items.get('agentBattery.codex')!;
  const countdown = host.items.get('agentBattery.codex.countdown')!;
  await fs.unlink(auth);
  watcher.remove.emit();
  t.mock.timers.tick(2000);
  await sampled.promise;
  await fs.writeFile(auth, contents);
  watcher.create.emit();
  releaseStat.release();
  await settle();
  equal(watcher.disposed, false);
  equal(main.disposed, false);
  equal(countdown.disposed, false);
  t.mock.timers.tick(1999);
  equal(stat.mock.callCount(), 2);
  equal(requests.mock.callCount(), 1);
  t.mock.timers.tick(1);
  await second.promise;
  await settle();
  equal(stat.mock.callCount(), 3);
  equal(requests.mock.callCount(), 2);
  equal(config.mock.callCount(), 0);
  equal(host.watchers.length, 1);
  equal(host.items.get('agentBattery.codex'), main);
  equal(main.visible, true);
  equal(watcher.disposed, false);
});

test('missing credential detail keeps the entire known ID until output redaction', async t => {
  const id = 'RavenX72AmberQ94';
  // These registered segments shrink at the output, so a leaked prefix would
  // remain visible even with the additional log header or a translated detail.
  const token = 'fixture-longer-token-'.repeat(6);
  const lead = resolve('/fixture') + sep + (token + sep).repeat(120);
  const padding = 16384 - Buffer.byteLength('未找到 ' + lead) - 8;
  const home = lead + '+='.repeat(8192).slice(0, padding) + id + '/' + 'x '.repeat(200) + 'end';
  const f = fixture(t, { agents: ['codex'], 'codex.home': home, language: 'en' });
  f.setCredentials({ kind: 'ok', accessToken: token, accountId: id });
  await f.start();
  t.mock.method(fs, 'open', async () => { throw Object.assign(new Error(), { code: 'ENOENT' }); });
  t.mock.method(fs, 'readFile', async () => '');
  f.setCredentials(await readCredentials(home));
  await f.refresh();
  const debug = (await f.debug()).providers.codex;
  equal(debug.lastError.kind, 'not_logged_in');
  for (let i = 0; i <= id.length - 8; i++) {
    const fragment = id.slice(i, i + 8);
    equal(f.logs.some(line => line.includes(fragment)), false);
    equal(f.clipboard.value.includes(fragment), false);
  }
  ok(debug.lastError.message.includes('[REDACTED]' + sep + 'x x '));
  ok(f.logs.at(-1)!.includes('[REDACTED]' + sep + 'x x '));
});

for (const [name, segment] of [['quote', 'Meadow"Amber'], ['backslash', 'Meadow\\Amber']]) {
  test(`serialized JSON redacts an account value formed by escaping a ${name}`, async t => {
    const id = JSON.stringify(segment).slice(1, -1);
    const f = fixture(t, { agents: ['codex'], 'codex.home': '~/.codex/' + segment });
    f.setCredentials({ kind: 'ok', accessToken: ACCESS, accountId: id });
    await f.start();
    const info = await f.debug();
    equal(f.clipboard.value.includes(id), false);
    equal(info.providers.codex.codexHome, displayedHome('.codex', '[REDACTED]'));
  });
}

test('redaction of JSON syntax copies only the withheld notice and logs the conflict', async t => {
  const f = fixture(t, { agents: ['codex'], language: 'en' });
  f.setCredentials({ kind: 'ok', accessToken: ACCESS, accountId: '"extension":' });
  await f.start();
  const before = f.logs.length;
  await f.invoke('copyDebugInfo');
  equal(f.clipboard.value, '{"error":"debug info withheld: redaction conflict"}');
  deepEqual(f.logs.slice(before), ['[agent-battery] Debug info withheld due to a redaction conflict.']);
  deepEqual(f.notifications, [
    'Debug info contained content that could not be safely redacted; a placeholder was copied. See the log.',
  ]);
});

for (const identity of ['account ID', 'token only']) {
  test(`switch by ${identity} clears all quota views while B is pending and after its first failure`, async t => {
    const f = fixture(t, { agents: ['codex'], display: 'text', language: 'en' });
    f.setCredentials({ kind: 'ok', accessToken: 'fixture-A', accountId: identity === 'account ID' ? 'account-A' : undefined });
    f.setOutcome(success(13));
    await f.start();
    f.invoke('showDetails');
    const pick = f.picks[0];
    equal(f.main().text, '$(ab-agent-codex) 87%');
    ok(pick.items.some(item => item.label.includes('87%')));
    equal((await f.debug()).providers.codex.snapshot.windows[0].usedPercent, 13);

    const pending = pendingUsage();
    f.setCredentials({ kind: 'ok', accessToken: identity === 'account ID' ? 'fixture-A' : 'fixture-B',
      accountId: identity === 'account ID' ? 'account-B' : undefined });
    f.setOutcome(pending.promise);
    const refresh = f.refresh();
    await settle();
    equal(f.requests.length, 2);

    async function assertNoOldQuota() {
      equal(f.main().text.includes('87%'), false);
      equal((f.main().tooltip as MarkdownString).value.includes('87%'), false);
      equal(pick.items.some(item => item.label.includes('87%')), false);
      const debug = (await f.debug()).providers.codex;
      equal(debug.snapshot, null);
      equal(debug.responseFields, null);
    }
    try {
      equal(f.main().text, '$(ab-agent-codex) $(sync~spin)');
      await assertNoOldQuota();
    } finally {
      pending.resolve(network());
      await refresh;
    }
    equal(f.main().text, '$(ab-agent-codex) $(cloud-offline)');
    await assertNoOldQuota();
  });
}

test('same token without an account ID retains stale quota on a transient failure', async t => {
  const f = fixture(t, { agents: ['codex'], display: 'text', language: 'en' });
  f.setCredentials({ kind: 'ok', accessToken: ACCESS });
  f.setOutcome(success(13));
  await f.start();
  f.invoke('showDetails');
  f.setOutcome(network());
  await f.refresh();
  equal(f.main().text, '$(ab-agent-codex) 87%');
  match(f.countdown().text, /\$\(history\)/);
  ok(f.picks[0].items.some(item => item.label.includes('87%')));
  const result = (await f.debug()).providers.codex;
  equal(result.lastError.kind, 'network');
  equal(result.snapshot.windows[0].usedPercent, 13);
  equal(f.clipboard.value.includes(ACCESS), false);
});

test('all extension output APIs receive text without registered special-character values', async t => {
  const characters = ['_', '*', '`', '[', ']', '\\', '"', '<', '>', '&', '|', '#', '\n', '\t', '\r'];
  const secrets = characters.map((character, index) => `Probe${index}${character}Example`);
  const rawSegment = 'Meadow_Amber';
  const escapedSegment = 'Meadow\\_Amber';
  host = makeHost({ agents: ['codex'], language: 'en',
    'codex.home': '~/.codex/' + [...secrets, rawSegment].join('/') }, true);
  const f = host;
  const main = () => f.items.get('agentBattery.codex')!;
  // Register the complete probe set before the first request publishes its paths.
  let home = '';
  const provider = createCodexProvider(async (dir) => {
    home = dir;
    if (missing) return readCredentials(home);
    return { kind: 'ok', accessToken: ACCESS, accountId };
  }, async () => outcome);
  t.mock.method(provider, 'detect', async () => true);
  const createFetch = provider.fetch;
  t.mock.method(provider, 'fetch', (context: import('../src/core/types').ProviderContext, signal: AbortSignal) => {
    for (const value of [...secrets, escapedSegment]) context.registerSecret(value);
    return createFetch(context, signal);
  });
  let missing = false;
  let accountId = 'probe-account-a';
  let outcome = success(13);
  if (outcome.ok) (outcome.body as Record<string, unknown>).plan_type = secrets.join(' ');
  const app = new AgentBattery('0.3.0', f.output as unknown as import('vscode').LogOutputChannel, [provider]);
  t.after(() => app.dispose());
  await app.start();
  await settle();
  equal(main().visible, true);
  await f.invoke('copyDebugInfo');
  f.invoke('showDetails');
  await f.invoke('selectAgents');
  f.invoke('showDetails');
  outcome = network(secrets.join(' '));
  await f.invoke('refresh');
  await f.invoke('copyDebugInfo');
  accountId = 'probe-account-b';
  await f.invoke('refresh');
  t.mock.method(fs, 'open', async () => { throw Object.assign(new Error(), { code: 'ENOENT' }); });
  t.mock.method(fs, 'readFile', async () => '');
  missing = true;
  await f.invoke('refresh');
  await f.invoke('copyDebugInfo');
  const missingTooltip = (main().tooltip as MarkdownString).value;

  // The current UI does not populate QuickPick.detail. Exercise that outlet,
  // along with the other fields, with the same registered values.
  const redactor = new SecretRedactor();
  for (const value of secrets) redactor.register(value);
  const sink = new OutputSink(() => [redactor]);
  const sample = secrets.join(' ');
  const pick = f.api.window.createQuickPick() as unknown as import('vscode').QuickPick<import('vscode').QuickPickItem>;
  sink.quickPickItems(pick, [{ label: sample, description: sample, detail: sample }]);
  const item = main() as unknown as import('vscode').StatusBarItem;
  sink.statusText(item, 'name', sample);
  sink.statusText(item, 'text', sample);
  sink.statusAccessibility(item, sample);
  sink.statusTooltip([item], sample, 'plain');
  await sink.notify('info', sample);
  await sink.notify('error', sample);

  const seen = new Set(f.sinkRecords.map(({ sink }) => sink));
  for (const outlet of ['log', 'clipboard', 'markdown', 'notice', 'status.name', 'status.text',
    'status.tooltip', 'status.accessibilityInformation', 'pick.label', 'pick.description', 'pick.detail']) ok(seen.has(outlet), outlet);
  for (const value of [...secrets, escapedSegment]) {
    equal(f.sinkRecords.filter(({ text }) => text.includes(value)).length, 0);
  }
  const markdownSeparator = sep === '/' ? '/' : '\\\\';
  ok(missingTooltip.includes(String.raw`\[REDACTED\]` + markdownSeparator + 'auth.json'));
});

test('final hover caps UTF-8 Markdown before handing it to VS Code', async t => {
  const f = fixture(t, { agents: ['codex'] });
  f.setOutcome(network('文 '.repeat(7000)));
  await f.start();
  const tooltip = (f.main().tooltip as MarkdownString).value;
  const marker = '…(truncated)';
  ok(tooltip.endsWith(marker));
  ok(Buffer.byteLength(tooltip) <= 16384 + Buffer.byteLength(marker));
  equal(tooltip.includes('�'), false);
});

test('throwing clipboard error code getter cannot reject the copy command', async t => {
  const f = fixture(t, { agents: ['codex'], language: 'en' });
  await f.start();
  f.api.env.clipboard.writeText = async () => {
    throw Object.defineProperty(new Error('clipboard failure'), 'code', {
      get() { throw new Error(ACCESS); },
    });
  };
  await f.invoke('copyDebugInfo');
  equal(f.errors.length, 1);
  equal(f.logs.filter(line => line.includes('Debug info failed')).length, 1);
  equal(f.sinkRecords.filter(({ text }) => text.includes(ACCESS)).length, 0);
});

test('the final output withholds text when a marker recreates a registered value', () => {
  const redactor = new SecretRedactor();
  const sink = new OutputSink(() => [redactor]);
  redactor.register('REDACTED');
  equal(sink.finalizeOutput('REDACTED', 'plain'), '');
  redactor.register('…(truncated)');
  equal(sink.finalizeOutput('a '.repeat(9000), 'plain'), '');
});

for (const [used, left, shownUsed] of [[0.5, 99, 1], [99.5, 0, 100], [0.4, 100, 0], [99.4, 1, 99]]) {
  test(`Codex used_percent ${used} renders ${left}% left in the status bar and hover`, async t => {
    const f = fixture(t, { agents: ['codex'], language: 'en' });
    f.setOutcome(success(used));
    await f.start();
    equal(f.main().text, `$(ab-agent-codex) $(ab-battery-${left})`);
    f.configure({ display: 'text' });
    equal(f.main().text, `$(ab-agent-codex) ${left}%`);
    const row = /^\| 5 hours \| (\d+)% \| (\d+)% \|/m.exec((f.main().tooltip as MarkdownString).value);
    ok(row);
    const remainingColumn = Number(row[1]);
    const usedColumn = Number(row[2]);
    deepEqual([remainingColumn, usedColumn], [left, shownUsed]);
    equal(remainingColumn + usedColumn, 100);
    equal(f.requests.length, 1);
  });
}

test('agentLabel and accessibility labels update immediately in both languages', async t => {
  const f = fixture(t, { agents: ['codex'], language: 'en' });
  const flight = pendingUsage();
  f.setOutcome(flight.promise);
  await f.start();
  equal(f.main().text, '$(ab-agent-codex) $(sync~spin)');
  deepEqual(f.main().accessibilityInformation, { label: 'Codex: refreshing' });
  f.configure({ language: 'zh-cn', agentLabel: 'letter' });
  equal(f.main().text, 'C $(sync~spin)');
  deepEqual(f.main().accessibilityInformation, { label: 'Codex：正在刷新' });

  flight.resolve(success());
  await settle();
  equal(f.main().text, 'C $(ab-battery-98)');
  deepEqual(f.main().accessibilityInformation, { label: 'Codex：剩余 98%' });
  f.configure({ language: 'en', agentLabel: 'invalid-value', display: 'text' });
  equal(f.main().text, '$(ab-agent-codex) 98%');
  deepEqual(f.main().accessibilityInformation, { label: 'Codex: 98% left' });
  equal(f.countdown().accessibilityInformation, undefined);
  equal(f.requests.length, 1);

  f.setOutcome({ ok: false, kind: 'auth', message: 'HTTP 401', status: 401, ms: 8 });
  await f.refresh();
  deepEqual(f.main().accessibilityInformation, { label: 'Codex: Credentials expired' });
  f.configure({ language: 'zh-cn' });
  deepEqual(f.main().accessibilityInformation, { label: 'Codex：凭证过期' });
});

test('clipboard copies 200 KB and exactly 256 KB of JSON, then withholds oversized UTF-8 JSON', async () => {
  host = makeHost({}, true);
  const sink = new OutputSink();
  // Keep each individual JSON value small while adjusting the full UTF-8 size.
  const entries = Array.from({ length: 50 }, () => '文'.repeat(1300));
  const base = JSON.stringify(entries);
  const jsonAtSize = (bytes: number) => base + ' '.repeat(bytes - Buffer.byteLength(base));
  for (const size of [200 * 1024, 256 * 1024]) {
    const json = jsonAtSize(size);
    equal(await sink.copyDebug(json), undefined);
    equal(host.clipboard.value, json);
    deepEqual(JSON.parse(host.clipboard.value), entries);
  }
  const oversized = jsonAtSize(256 * 1024 + 1);
  equal(await sink.copyDebug(oversized), 'size');
  deepEqual(JSON.parse(host.clipboard.value), { error: 'debug info withheld: exceeds 256 KB' });
});

test('copy debug command writes one size notice when the serialized snapshot exceeds 256 KB', async t => {
  const f = fixture(t, { agents: ['codex'], language: 'en' });
  const outcome = success();
  if (outcome.ok) {
    const fields = Object.fromEntries(Array.from({ length: 4_800 }, (_, i) => [
      `diagnostics.window.quota.snapshot.additional.field.${i}`, true,
    ]));
    outcome.body = { ...outcome.body as object, ...fields };
  }
  f.setOutcome(outcome);
  await f.start();
  const before = f.logs.length;
  deepEqual(await f.debug(), { error: 'debug info withheld: exceeds 256 KB' });
  deepEqual(f.notifications, ['Debug info exceeds 256 KB. A placeholder was copied. See the log.']);
  deepEqual(f.logs.slice(before), ['[agent-battery] Debug info withheld because it exceeds 256 KB.']);
});

test('copy command resolves and logs one safe warning if its notification rejects', async t => {
  const f = fixture(t, { agents: ['codex'], language: 'en' });
  await f.start();
  const before = f.logs.length;
  const notice = t.mock.method(f.api.window, 'showInformationMessage', async () => {
    throw Object.assign(new TypeError(`${ACCESS} ${ACCOUNT}`), { code: 'EIO' });
  });
  await f.invoke('copyDebugInfo');
  await settle();
  equal(notice.mock.callCount(), 1);
  ok(JSON.parse(f.clipboard.value).providers.codex.snapshot);
  deepEqual(f.logs.slice(before), ['[agent-battery] Notification failed (TypeError · EIO)']);
});

const failingCommands = {
  refresh: (t, f, fail) => { t.mock.method(f.main(), 'show', fail); },
  selectAgents: (t, f, fail) => { t.mock.method(f.api.window, 'createQuickPick', fail); },
  showDetails: (t, f, fail) => { t.mock.method(f.api.window, 'createQuickPick', fail); },
  showLog: (t, f, fail) => { t.mock.method(f.output, 'show', fail); },
  copyDebugInfo: (t, f, fail) => { t.mock.method(f.api.env.clipboard, 'writeText', async () => fail()); },
  openSettings: (t, f, fail) => { t.mock.method(f.api.commands, 'executeCommand', async () => fail()); },
} satisfies Record<string, (t: TestContext, f: ReturnType<typeof fixture>, fail: () => never) => void>;

for (const [command, inject] of Object.entries(failingCommands)) {
  test(`${command} resolves after a host failure and logs only its safe type and code`, async t => {
    const f = fixture(t, { agents: ['codex'], language: 'en' });
    await f.start();
    inject(t, f, () => {
      const error = Object.assign(new TypeError(`${ACCESS}: ${ACCOUNT}`), {
        name: ACCOUNT, code: command === 'showLog' ? ACCOUNT : 'EACCES',
      });
      throw error;
    });
    const before = f.logs.length;
    const result = f.invoke(command);
    ok(result instanceof Promise);
    await result;
    const lines = f.logs.slice(before);
    equal(lines.length, 1);
    match(lines[0], /TypeError/);
    equal(lines[0].includes('EACCES'), command !== 'showLog');
    equal(f.sinkRecords.filter(({ text }) => text.includes(ACCESS) || text.includes(ACCOUNT)).length, 0);
  });
}

test('activation resolves and disposes previously registered commands after a registration failure', async t => {
  host = makeHost({ agents: [] }, true);
  const f = host;
  const memento = {
    get: () => true,
    update: async () => {},
  };
  const context = {
    globalState: memento, workspaceState: memento, extension: { packageJSON: { version: '0.3.0' } }, subscriptions: [],
  };
  const register = f.api.commands.registerCommand;
  t.mock.method(f.api.commands, 'registerCommand', (command: string, handler: () => unknown) => {
    if (command === 'agentBattery.showDetails') throw Object.assign(new RangeError(ACCESS), { code: 'EIO' });
    return register(command, handler);
  });
  const { activate } = load<typeof import('../src/extension')>('../src/extension');
  await activate(context as unknown as import('vscode').ExtensionContext);
  deepEqual(f.logs, ['[agent-battery] Activation failed (RangeError · EIO)']);
  equal(f.commands.size, 0);
  equal(f.output.disposed, true);
});

for (const stage of ['countdown item', 'watcher', 'watcher subscription']) {
  test(`monitor construction rolls back after failure creating the ${stage}`, async t => {
    const f = fixture(t, { agents: ['codex'] });
    const failure = new Error('fixture setup failure');
    const timeouts = t.mock.method(globalThis, 'setTimeout');
    const cleared = t.mock.method(globalThis, 'clearTimeout');
    const intervals = t.mock.method(globalThis, 'setInterval');
    if (stage === 'countdown item') {
      const create = f.api.window.createStatusBarItem;
      t.mock.method(f.api.window, 'createStatusBarItem', (id: string, align: number, priority: number) => {
        if (id.endsWith('.countdown')) throw failure;
        return create(id, align, priority);
      });
    } else {
      const create = f.api.workspace.createFileSystemWatcher;
      t.mock.method(f.api.workspace, 'createFileSystemWatcher', (pattern: RelativePattern) => {
        if (stage === 'watcher') throw failure;
        const watcher = create(pattern);
        const dispose = watcher.dispose.bind(watcher);
        t.mock.method(watcher, 'dispose', () => {
          dispose();
          throw new TypeError(ACCESS); // Later resources must still be released.
        });
        t.mock.method(watcher, 'onDidDelete', () => {
          watcher.change.emit(); // Starts the debounce timer before setup finishes.
          throw failure;
        });
        return watcher;
      });
    }
    await rejects(f.start(), error => error === failure);
    equal(f.items.size, stage === 'countdown item' ? 1 : 2);
    for (const item of f.items.values()) equal(item.disposed, true);
    equal(f.watchers.length, stage === 'watcher subscription' ? 1 : 0);
    for (const watcher of f.watchers) {
      equal(watcher.disposed, true);
      equal(watcher.change.listeners.size + watcher.create.listeners.size + watcher.remove.listeners.size, 0);
      deepEqual(f.logs, ['[codex] Could not dispose a monitor resource (TypeError)']);
    }
    equal(timeouts.mock.callCount(), stage === 'watcher subscription' ? 1 : 0);
    for (const { result } of timeouts.mock.calls) {
      ok(cleared.mock.calls.some(call => call.arguments[0] === result));
    }
    equal(intervals.mock.callCount(), 0);
    equal(f.requests.length, 0);
  });
}
