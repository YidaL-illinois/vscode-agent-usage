import * as vscode from 'vscode';
import { resolveLanguage, t } from './core/i18n';
import { OutputSink } from './ui/outputSink';

const sink = new OutputSink();

const noticeFlag = 'agentBattery.oldExtensionNotified';
const mappings = [
  ['refreshIntervalMinutes', 'refreshIntervalMinutes'],
  ['warningThreshold', 'warningThreshold'],
  ['criticalThreshold', 'criticalThreshold'],
  ['pauseWhenUnfocused', 'pauseWhenUnfocused'],
  ['codexHome', 'codex.home'],
  ['showResetCountdown', 'display'],
  ['displayMode', undefined],
] as const;

export function migratedValue(key: string, value: unknown): { key: string; value: unknown } | undefined {
  const target = mappings.find(([source]) => source === key)?.[1];
  if (target === undefined || value === undefined) return undefined;
  if (key !== 'showResetCountdown') return { key: target, value };
  if (value === 'off') return { key: target, value: 'battery' };
  if (value === 'first' || value === 'all') return { key: target, value: 'batteryCountdown' };
  return undefined;
}

export async function migrateSettings(
  context: { globalState: vscode.Memento; workspaceState: vscode.Memento }, output: vscode.LogOutputChannel,
): Promise<void> {
  const old = vscode.workspace.getConfiguration('codexMonitor');
  const next = vscode.workspace.getConfiguration('agentBattery');
  const language = resolveLanguage(next.get('language'), vscode.env.language);
  const scopes = [
    { state: context.globalState, flag: 'global', field: 'globalValue', target: vscode.ConfigurationTarget.Global },
    { state: context.workspaceState, flag: 'workspace', field: 'workspaceValue', target: vscode.ConfigurationTarget.Workspace },
  ] as const;
  for (const { state, flag, field, target } of scopes) {
    const marker = `agentBattery.migratedV03.${flag}`;
    if (state.get(marker)) continue;
    try {
      await state.update(marker, true);
    } catch {
      sink.log(output, 'warn', `[agent-battery] ${t(language, 'migrationKeyError', marker)}`);
      continue;
    }
    const changed: string[] = [];
    for (const [key] of mappings) {
      const entry = migratedValue(key, old.inspect(key)?.[field]);
      if (!entry || next.inspect(entry.key)?.[field] !== undefined) continue;
      try {
        await next.update(entry.key, entry.value, target);
        changed.push(`agentBattery.${entry.key}`);
      } catch {
        sink.log(output, 'warn', `[agent-battery] ${t(language, 'migrationKeyError', entry.key)}`);
      }
    }
    sink.log(output, 'info', `[agent-battery] ${t(language, 'log.migration', changed.join(', '))}`);
    if (flag === 'workspace') {
      const skipped = new Set<string>();
      for (const folder of vscode.workspace.workspaceFolders ?? []) {
        const config = vscode.workspace.getConfiguration('codexMonitor', folder.uri);
        for (const [key] of mappings) {
          if (config.inspect(key)?.workspaceFolderValue !== undefined) skipped.add(`codexMonitor.${key}`);
        }
      }
      if (skipped.size) sink.log(output, 'info', `[agent-battery] ${t(language, 'folderSkipped', [...skipped].join(', '))}`);
    }
  }
}

export async function notifyOldExtension(state: vscode.Memento, output?: vscode.LogOutputChannel): Promise<void> {
  if (state.get(noticeFlag) || !vscode.extensions.getExtension('deric-local.my-codex-monitor')) return;
  const language = resolveLanguage(vscode.workspace.getConfiguration('agentBattery').get('language'), vscode.env.language);
  await state.update(noticeFlag, true);
  void sink.notify('info', t(language, 'oldExtension'), output, language);
}
