import * as vscode from 'vscode';
import { normalizeThresholds } from '../core/format';
import { resolveLanguage, t } from '../core/i18n';
import { redact } from '../core/redact';
import { PROVIDERS } from '../core/registry';
import { clampIntervalMinutes } from '../core/scheduler';
import { resolveActive } from '../core/selection';
import type { Provider, ProviderContext, ProviderId, ResolvedSettings } from '../core/types';
import { resolveCodexHome } from '../providers/codex/codexHome';
import { describeFailure, OutputSink } from './outputSink';
import { ProviderMonitor, type RefreshReason } from './providerMonitor';
import { chooseAgents, showDetails } from './quickPicks';

const section = 'agentBattery';

export class AgentBattery implements vscode.Disposable {
  private readonly monitors = new Map<ProviderId, ProviderMonitor>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly output: vscode.LogOutputChannel;
  private readonly sink = new OutputSink(() => this.activeMonitors().map(monitor => monitor.secrets));
  private readonly ids: ProviderId[];
  private settings: ResolvedSettings;
  private effectiveDetected = new Set<ProviderId>();
  private unknownIds = new Set<string>();
  private countdownTimer?: NodeJS.Timeout;
  private placeholder?: vscode.StatusBarItem;
  private picker?: vscode.Disposable;
  private updateDetails?: () => void;
  private pickerGeneration = 0;
  private selectionGeneration = 0;
  private reconciliation?: Promise<boolean>;
  private manualRefresh?: Promise<void>;
  private focused = vscode.window.state.focused;
  private disposed = false;

  constructor(
    private readonly version: string,
    output: vscode.LogOutputChannel,
    private readonly providers = PROVIDERS,
    private readonly now = Date.now,
  ) {
    this.output = output;
    this.ids = providers.map(({ id }) => id);
    this.settings = this.readSettings();
  }

  start(): Promise<boolean> {
    const command = (name: string, handler: () => unknown) => {
      const run = async () => {
        try {
          await handler();
        } catch (error) {
          this.reportFailure('log.commandError', name, describeFailure(error));
        }
      };
      const invoke = name === 'refresh'
        ? () => this.manualRefresh ??= run().finally(() => { this.manualRefresh = undefined; })
        : run;
      this.subscriptions.push(vscode.commands.registerCommand(`${section}.${name}`, invoke));
    };
    command('refresh', () => this.runManualRefresh());
    command('selectAgents', () => this.openSelection());
    command('showDetails', () => {
      this.pickerGeneration++;
      this.picker?.dispose();
      this.picker = showDetails(
        () => ({ monitors: this.activeMonitors(), language: this.settings.language, now: this.now() }),
        this.sink,
        listener => {
          this.updateDetails = listener;
          return () => { this.updateDetails = undefined; };
        },
      );
    });
    command('showLog', () => this.output.show());
    command('copyDebugInfo', () => this.copyDebugInfo());
    command('openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', '@ext:deric-local.agent-battery'));
    this.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(section)) this.applySettings();
    }));
    this.subscriptions.push(vscode.window.onDidChangeWindowState(({ focused }) => this.onFocusChange(focused)));
    return this.reconcile('startup').then(applied => {
      if (!this.disposed) this.log('info', t(this.settings.language, 'controllerStart', this.version, [...this.monitors.keys()].join(', ')));
      return applied;
    });
  }

  private readSettings(): ResolvedSettings {
    const config = vscode.workspace.getConfiguration(section);
    const agents = config.get<unknown>('agents');
    const display = config.get('display');
    const drivingWindow = config.get('drivingWindow');
    const language = resolveLanguage(config.get('language'), vscode.env.language);
    const { warning, critical, swapped } = normalizeThresholds(config.get('warningThreshold'), config.get('criticalThreshold'));
    if (swapped) this.log('warn', t(language, 'log.thresholds', warning, critical));
    return {
      agents: Array.isArray(agents) ? agents.filter((entry): entry is string => typeof entry === 'string') : ['auto'],
      display: display === 'batteryCountdown' || display === 'text' ? display : 'battery',
      agentLabel: config.get('agentLabel') === 'letter' ? 'letter' : 'icon',
      drivingWindow: drivingWindow === 'short' || drivingWindow === 'long' ? drivingWindow : 'tightest',
      refreshIntervalMinutes: clampIntervalMinutes(config.get('refreshIntervalMinutes')),
      thresholds: { warning, critical },
      pauseWhenUnfocused: config.get('pauseWhenUnfocused') !== false,
      language,
      codexHome: resolveCodexHome(config.get('codex.home')),
    };
  }

  private context(): ProviderContext {
    return {
      settings: this.settings,
      userAgent: `my-codex-monitor/${this.version} (vscode ${vscode.version})`,
      now: this.now,
      reportAccount: () => {},
      registerSecret: () => {}, // Metadata detection has no credentials to register.
    };
  }

  private async detect(providers: readonly Provider[], context: ProviderContext): Promise<Set<ProviderId>> {
    const results = await Promise.all(providers.map(async (provider) => {
      try {
        return await provider.detect(context) ? provider.id : undefined;
      } catch {
        if (!this.disposed) this.log('warn', t(context.settings.language, 'log.detectionError'), provider.id);
        return undefined;
      }
    }));
    return new Set(results.filter((id) => id !== undefined));
  }

  private async reconcile(reason: RefreshReason, stillCurrent?: () => boolean): Promise<boolean> {
    let check = this.resolveSelection(reason, stillCurrent);
    this.reconciliation = check;
    while (!await check) {
      if (this.disposed || check === this.reconciliation) return false;
      check = this.reconciliation;
    }
    return true;
  }

  private async resolveSelection(reason: RefreshReason, stillCurrent?: () => boolean): Promise<boolean> {
    const generation = ++this.selectionGeneration;
    const context = this.context();
    const { agents, language } = context.settings;
    const auto = agents.includes('auto');
    if (!auto) {
      for (const id of agents) {
        if (!this.ids.some((known) => known === id) && !this.unknownIds.has(id)) {
          this.unknownIds.add(id);
          this.log('warn', t(language, 'log.unknownAgent'));
        }
      }
    }
    const candidates = auto ? this.providers : this.providers.filter(({ id }) => agents.includes(id));
    const detected = candidates.length ? await this.detect(candidates, context) : new Set<ProviderId>();
    if (this.disposed || generation !== this.selectionGeneration || stillCurrent?.() === false) return false;

    this.effectiveDetected = detected;
    const active = resolveActive(agents, this.ids, detected);
    this.removeInactive(active);
    for (const id of active) {
      if (this.monitors.has(id)) continue;
      const index = this.ids.indexOf(id);
      const monitor = new ProviderMonitor(this.providers[index], index, this.context(), this.focused,
        this.output, this.sink, this.version, () => this.updateViews(), stillCurrent => this.reconcile('credentials', stillCurrent));
      this.monitors.set(id, monitor);
      monitor.render();
      if (reason !== 'manual') {
        void monitor.refresh(reason).catch(error => this.reportFailure('log.refreshError', describeFailure(error)));
      }
    }
    this.renderPlaceholder();
    this.updateViews();
    return true;
  }

  private removeInactive(active: readonly ProviderId[]): void {
    for (const [id, monitor] of this.monitors) {
      if (active.includes(id)) continue;
      monitor.dispose();
      this.monitors.delete(id);
    }
  }

  private applySettings(): void {
    const previous = this.settings;
    this.settings = this.readSettings();
    const { agents, codexHome, language } = this.settings;
    this.log('info', t(language, 'log.settings'));
    const directoryChanged = previous.codexHome !== codexHome;
    const selected = resolveActive(agents, this.ids, this.effectiveDetected);
    this.removeInactive(directoryChanged ? selected.filter((id) => id !== 'codex') : selected);
    for (const monitor of this.monitors.values()) monitor.updateContext(this.context());

    if (directoryChanged || agents.join('\0') !== previous.agents.join('\0')) {
      this.pickerGeneration++;
      void this.reconcile('settings');
    }
    this.renderPlaceholder();
    this.updateViews();
  }

  private onFocusChange(focused: boolean): void {
    if (focused === this.focused) return;
    this.focused = focused;
    this.updateCountdown();
    if (!focused) {
      for (const monitor of this.monitors.values()) monitor.setFocused(false);
      return;
    }
    for (const monitor of this.monitors.values()) monitor.render();
    void this.reconcile('focus').then(applied => {
      if (applied && !this.disposed && this.focused) {
        for (const monitor of this.monitors.values()) monitor.setFocused(true);
        this.updateCountdown();
      }
    });
  }

  private async runManualRefresh(): Promise<void> {
    if (!await this.reconcile('manual')) return;
    await Promise.all(this.activeMonitors().map((monitor) => monitor.refresh('manual', true)));
  }

  private activeMonitors(): ProviderMonitor[] {
    return this.ids.flatMap((id) => {
      const monitor = this.monitors.get(id);
      return monitor ? [monitor] : [];
    });
  }

  private renderPlaceholder(): void {
    if (this.monitors.size > 0) {
      this.placeholder?.dispose();
      this.placeholder = undefined;
      return;
    }
    this.placeholder ??= vscode.window.createStatusBarItem('agentBattery.placeholder', vscode.StatusBarAlignment.Right, 10000);
    this.sink.statusText(this.placeholder, 'name', 'Agent Battery');
    this.sink.statusText(this.placeholder, 'text', '$(plug) Agent Battery');
    this.sink.statusTooltip([this.placeholder], t(this.settings.language, 'noAgents'), 'plain');
    this.placeholder.command = 'agentBattery.selectAgents';
    this.placeholder.show();
  }

  private updateViews(): void {
    this.updateDetails?.();
    this.updateCountdown();
  }

  private updateCountdown(): void {
    const shouldTick = !this.disposed && (!this.settings.pauseWhenUnfocused || this.focused) &&
      [...this.monitors.values()].some(({ hasCountdown }) => hasCountdown);
    if (!shouldTick) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = undefined;
      return;
    }
    this.countdownTimer ??= setInterval(() => {
      for (const monitor of this.monitors.values()) monitor.render();
    }, 60_000);
  }

  private async openSelection(): Promise<void> {
    const generation = ++this.pickerGeneration;
    const detected = await this.detect(this.providers, this.context());
    if (this.disposed || generation !== this.pickerGeneration) return;
    const { agents, language } = this.settings;
    this.picker?.dispose();
    this.picker = chooseAgents(this.providers, detected, agents, language, this.sink, (value) => {
      void Promise.resolve(vscode.workspace.getConfiguration(section).update('agents', value, vscode.ConfigurationTarget.Global))
        .catch(() => { if (!this.disposed) this.log('warn', t(language, 'log.selectError')); });
    });
  }

  private async copyDebugInfo(): Promise<void> {
    const { codexHome: _codexHome, language, ...settings } = this.settings;
    const monitors = this.activeMonitors();
    let stage: 'debugBuild' | 'clipboard' = 'debugBuild';
    let result: Awaited<ReturnType<OutputSink['copyDebug']>>;
    try {
      const info = {
        extension: `agent-battery ${this.version}`,
        vscode: vscode.version,
        platform: `${process.platform} ${process.arch}`,
        language,
        settings: { ...settings, agents: settings.agents.filter((id) => id === 'auto' || this.ids.some((known) => known === id)) },
        active: monitors.map(({ provider }) => provider.id),
        providers: Object.fromEntries(monitors.map((monitor) =>
          [monitor.provider.id, monitor.debugSnapshot(this.effectiveDetected.has(monitor.provider.id))],
        )),
      };
      const secrets = monitors.map(monitor => monitor.secrets);
      const serialized = JSON.stringify(info, (_key, value) => typeof value === 'string' ? redact(value, ...secrets) : value, 2);
      stage = 'clipboard';
      result = await this.sink.copyDebug(serialized, this.output, language);
    } catch (error) {
      if (this.disposed) return;
      this.sink.reportDebugFailure(this.output, language, stage, error);
      result = 'failed';
    }
    if (this.disposed) return;
    if (result === 'failed') {
      void this.sink.notify('error', t(language, 'copyFailed'), this.output, language);
      return;
    }
    if (result) this.reportFailure(result === 'size' ? 'debugTooLarge' : 'debugRedactionConflict');
    const notice = result === 'size' ? 'copyTooLarge' : result ? 'copyWithheld' : 'copied';
    void this.sink.notify('info', t(language, notice), this.output, language);
  }

  private log(level: 'info' | 'warn', message: string, provider?: ProviderId): void {
    this.sink.log(this.output, level, `[${provider ?? 'agent-battery'}] ${message}`);
  }

  reportFailure(key: 'debugTooLarge' | 'debugRedactionConflict' | 'log.activationError' | 'log.commandError' | 'log.refreshError', ...args: string[]): void {
    this.sink.reportFailure(this.output, `[agent-battery] ${t(this.settings.language, key, ...args)}`);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.removeInactive([]);
    this.updateCountdown();
    this.placeholder?.dispose();
    this.picker?.dispose();
    for (const subscription of this.subscriptions.splice(0)) subscription.dispose();
    this.output.dispose();
  }
}
