import * as vscode from 'vscode';
import { errorLabel, render, safePlan } from '../core/format';
import { localizeDetail, t } from '../core/i18n';
import { redactPath, redactText, SecretRedactor } from '../core/redact';
import { isDue, nextDelayMs } from '../core/scheduler';
import type { Provider, ProviderContext, ProviderResult, UsageSnapshot, ViewState } from '../core/types';
import { tildify } from '../providers/codex/codexHome';
import { describeFailure, type OutputSink } from './outputSink';
import { StatusItem } from './statusItem';

export type RefreshReason = 'startup' | 'manual' | 'timer' | 'focus' | 'settings' | 'credentials';
type Attempt = { at: number; reason: RefreshReason; result?: ProviderResult };

export class ProviderMonitor implements vscode.Disposable {
  private readonly statusItem: StatusItem;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly targets: ReturnType<Provider['watchTargets']>;
  private inFlight?: Promise<void>;
  private controller?: AbortController;
  private refreshTimer?: NodeJS.Timeout;
  private watcherTimer?: NodeJS.Timeout;
  private pendingCredentialRefresh = false;
  private pendingDelete = false;
  private deleteCheck?: symbol;
  private consecutiveAuthExpired = 0;
  private loggedStart = false;
  readonly secrets = new SecretRedactor();
  private nextDueAt?: number;
  private attempt?: Attempt;
  private snapshot?: UsageSnapshot;
  private accountKey?: string;
  private consecutiveFailures = 0;
  private busy = false;
  private disposed = false;
  state: ViewState = { kind: 'loading' };
  hasCountdown = false;

  constructor(
    readonly provider: Provider,
    index: number,
    private context: ProviderContext,
    private focused: boolean,
    private readonly output: vscode.LogOutputChannel,
    private readonly sink: OutputSink,
    private readonly version: string,
    private readonly onRender: () => void,
    private readonly recheckSelection: (stillCurrent: () => boolean) => Promise<boolean>,
  ) {
    try {
      this.statusItem = new StatusItem(provider, index, sink, this.disposables);
      this.targets = provider.watchTargets(context);
      for (const { dir, file } of this.targets) {
        const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), file));
        this.disposables.push(watcher);
        this.disposables.push(watcher.onDidChange(this.onFileChange));
        this.disposables.push(watcher.onDidCreate(this.onFileChange));
        this.disposables.push(watcher.onDidDelete(() => { this.pendingDelete = true; this.onFileChange(); }));
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  updateContext(context: ProviderContext): void {
    const prior = this.context.settings;
    this.context = context;
    if (context.settings.refreshIntervalMinutes !== prior.refreshIntervalMinutes && this.attempt) {
      this.nextDueAt = this.attempt.at + context.settings.refreshIntervalMinutes * 60_000;
    }
    this.render();
    if (this.pendingCredentialRefresh && !this.paused && !this.inFlight && !this.watcherTimer) void this.flushFileChange();
    else this.schedule();
  }

  private get paused(): boolean {
    return this.context.settings.pauseWhenUnfocused && !this.focused;
  }

  setFocused(focused: boolean): void {
    this.focused = focused;
    if (focused) this.render();
    if (this.paused && this.watcherTimer) {
      clearTimeout(this.watcherTimer);
      this.watcherTimer = undefined;
    }
    if (focused && this.pendingCredentialRefresh) {
      if (!this.inFlight) void this.flushFileChange();
      return;
    }
    if (focused && !this.deleteCheck && this.context.settings.pauseWhenUnfocused && isDue(this.nextDueAt, this.context.now())) {
      void this.refresh('focus');
    } else {
      this.schedule();
    }
  }

  refresh(reason: RefreshReason, manual = false): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (manual) {
      this.busy = true;
      this.render();
    }
    if (this.inFlight) return this.inFlight;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    this.nextDueAt = undefined;
    const controller = new AbortController();
    this.controller = controller;
    const context: ProviderContext = {
      ...this.context,
      reportAccount: key => {
        if (this.disposed || this.accountKey === key) return;
        this.clearSnapshot();
        this.accountKey = key;
        this.consecutiveFailures = 0;
        this.consecutiveAuthExpired = 0;
        this.state = { kind: 'loading' };
        this.render();
      },
      registerSecret: value => { if (!this.disposed) this.secrets.register(value); },
    };
    const attempt: Attempt = { at: context.now(), reason };
    this.attempt = attempt;
    this.inFlight = Promise.resolve()
      .then(() => this.disposed ? undefined : this.provider.fetch(context, controller.signal))
      .catch((): ProviderResult => ({ kind: 'error', error: 'api_error', transient: false }))
      .then((result) => {
        if (result && !this.disposed) this.applyResult(attempt, result);
      })
      .finally(() => {
        this.controller = undefined;
        this.inFlight = undefined;
        this.busy = false;
        if (this.disposed) return;
        this.render();
        if (this.pendingCredentialRefresh && !this.paused) {
          void this.flushFileChange();
          return;
        }
        const result = attempt.result;
        this.nextDueAt ??= this.context.now() + nextDelayMs(
          this.context.settings.refreshIntervalMinutes, this.consecutiveFailures, result?.kind === 'error' && result.transient,
        );
        this.schedule();
      });
    return this.inFlight;
  }

  private applyResult(attempt: Attempt, result: ProviderResult): void {
    const { language } = this.context.settings;
    if (!result.accountKey || result.accountKey !== this.accountKey) this.clearSnapshot();

    if (result.accountKey) this.secrets.register(result.accountKey);
    if (result.kind === 'error' && result.detail) {
      const missing = t('zh-cn', 'detail.missingFile', '');
      const detail = result.detail.startsWith(missing)
        ? missing + redactPath(tildify(result.detail.slice(missing.length)), this.secrets)
        : result.detail;
      result = { ...result, detail: redactText(detail, [this.secrets]) };
    }
    attempt.result = result;
    if (!this.loggedStart) {
      this.loggedStart = true;
      this.log('info', t(language, 'log.start', `agent-battery ${this.version}`, this.displayPaths()));
    }
    this.consecutiveAuthExpired = result.kind === 'error' && result.error === 'auth_expired' ? this.consecutiveAuthExpired + 1 : 0;
    if (result.kind === 'ok') {
      const { plan, fieldNames } = result.snapshot;
      this.snapshot = {
        ...result.snapshot,
        plan: plan === undefined ? undefined : redactText(plan, [this.secrets]),
        fieldNames: fieldNames.map(key => redactText(key, [this.secrets])),
      };
      this.accountKey = result.accountKey;
      this.consecutiveFailures = 0;
      this.state = { kind: 'ok', snapshot: this.snapshot };
      const summary = result.snapshot.windows.map((window) => `${window.label} ${Math.round(window.usedPercent)}%`);
      if (result.http) summary.unshift(`HTTP ${result.http.status}`, `${result.http.ms} ms`);
      this.log('info', [t(language, 'log.success', t(language, `reason.${attempt.reason}`)), ...summary].join(' · '));
      return;
    }

    if (result.error === 'not_logged_in' || result.error === 'credential_unavailable' || result.error === 'unsupported_auth') {
      this.clearSnapshot();
    }
    this.consecutiveFailures++;
    const { error, detail } = result;
    this.state = result.transient && this.snapshot && this.consecutiveFailures < 3
      ? { kind: 'ok', snapshot: this.snapshot, stale: { error, message: detail ?? '' } }
      : { kind: 'error', error, detail, consecutiveAuthExpired: this.consecutiveAuthExpired };
    const label = errorLabel(error, language);
    const message = detail ? localizeDetail(detail, language) : undefined;
    this.log('warn', t(language, 'log.failure', message ? `${label} · ${message}` : label, this.consecutiveFailures));
  }

  private clearSnapshot(): void {
    this.snapshot = undefined;
    this.accountKey = undefined;
  }

  private schedule(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    if (this.disposed || this.inFlight || this.pendingCredentialRefresh || this.deleteCheck || this.nextDueAt === undefined ||
        (this.context.settings.pauseWhenUnfocused && !this.focused)) return;
    this.refreshTimer = setTimeout(() => void this.refresh('timer'), Math.max(0, this.nextDueAt - this.context.now()));
  }

  private readonly onFileChange = () => {
    if (this.deleteCheck) {
      this.deleteCheck = undefined;
      this.pendingDelete = true;
    }
    this.pendingCredentialRefresh = true;
    clearTimeout(this.watcherTimer);
    this.watcherTimer = undefined;
    if (this.pendingDelete && this.context.settings.agents.includes('auto')) clearTimeout(this.refreshTimer);
    if (!this.inFlight && !this.paused) {
      this.watcherTimer = setTimeout(() => void this.flushFileChange(), 2_000);
    }
  };

  private async flushFileChange(): Promise<void> {
    clearTimeout(this.watcherTimer);
    this.watcherTimer = undefined;
    if (this.disposed || this.paused || this.inFlight) return;
    this.pendingCredentialRefresh = false;
    const check = this.pendingDelete && this.context.settings.agents.includes('auto');
    this.pendingDelete = false;
    if (check) {
      const generation = Symbol();
      this.deleteCheck = generation;
      const stillCurrent = () => !this.disposed && this.deleteCheck === generation;
      try {
        if (!await this.recheckSelection(stillCurrent) || !stillCurrent()) return;
      } finally {
        if (this.deleteCheck === generation) this.deleteCheck = undefined;
      }
    }
    if (this.disposed || this.pendingDelete) return;
    if (this.paused) this.pendingCredentialRefresh = true;
    else await this.refresh('credentials');
  }

  render(): void {
    const result = render(this.provider, this.state, this.context.settings, this.context.now(), this.busy);
    this.hasCountdown = result.hasCountdown;
    this.statusItem.apply(result);
    this.onRender();
  }

  private displayPaths(): string {
    return [...new Set(this.targets.map(({ dir }) => redactPath(tildify(dir), this.secrets)))].join(' · ');
  }

  private log(level: 'info' | 'warn', text: string): void {
    this.sink.log(this.output, level, `[${this.provider.id}] ${text}`);
  }

  debugSnapshot(detected: boolean) {
    const { attempt, snapshot, consecutiveFailures } = this;
    const { language } = this.context.settings;
    const { result } = attempt ?? {};
    const keys = snapshot?.fieldNames.filter((key) => /^[a-z][a-z0-9_.]{0,63}$/.test(key));
    const omitted = snapshot && keys ? snapshot.fieldNames.length - keys.length : 0;
    if (omitted) keys?.push(t(language, 'otherFields', omitted));
    return {
      detected,
      ...(this.provider.id === 'codex' ? { codexHome: this.displayPaths() } : {}),
      lastAttempt: attempt ? new Date(attempt.at).toJSON() : null,
      lastReason: attempt ? t(language, `reason.${attempt.reason}`) : null,
      lastHttpStatus: result?.http?.status ?? null,
      lastDurationMs: result?.http?.ms ?? null,
      lastError: result?.kind === 'error' ? { kind: result.error, message: result.detail ? localizeDetail(result.detail, language) : null } : null,
      consecutiveFailures,
      responseFields: keys ?? null,
      snapshot: snapshot ? {
        plan: snapshot.plan === undefined ? null : safePlan(snapshot.plan, language),
        limitReached: snapshot.limitReached,
        fetchedAt: new Date(snapshot.fetchedAt).toJSON(),
        windows: snapshot.windows.map(({ id, usedPercent, windowSeconds, resetAt }) => ({
          id, usedPercent, windowSeconds: windowSeconds ?? null,
          resetAt: resetAt === undefined ? null : new Date(resetAt).toJSON(),
        })),
      } : null,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.controller?.abort();
    clearTimeout(this.refreshTimer);
    clearTimeout(this.watcherTimer);
    this.clearSnapshot();
    this.attempt = undefined;
    this.state = { kind: 'loading' };
    for (const disposable of this.disposables.splice(0).reverse()) {
      try {
        disposable.dispose();
      } catch (error) {
        const message = t(this.context.settings.language, 'log.disposeError', describeFailure(error));
        this.sink.reportFailure(this.output, `[${this.provider.id}] ${message}`);
      }
    }
    this.secrets.clear();
  }
}
