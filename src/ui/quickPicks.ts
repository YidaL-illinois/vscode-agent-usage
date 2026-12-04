import * as vscode from 'vscode';
import { remainingPercent } from '../core/battery';
import { errorHint, errorLabel, orderedWindows, resetTime } from '../core/format';
import { t } from '../core/i18n';
import type { Language, Provider, ProviderId } from '../core/types';
import type { OutputSink } from './outputSink';
import type { ProviderMonitor } from './providerMonitor';

interface AgentItem extends vscode.QuickPickItem {
  id: ProviderId | 'auto';
}

function open<T extends vscode.QuickPickItem>(
  pick: vscode.QuickPick<T>, onAccept: (items: readonly T[]) => void, onClose?: () => void,
): vscode.Disposable {
  const subscriptions = [
    pick.onDidAccept(() => {
      const items = pick.selectedItems;
      pick.hide();
      onAccept(items);
    }),
    pick.onDidHide(() => dispose()),
  ];
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    onClose?.();
    for (const subscription of subscriptions) subscription.dispose();
    pick.dispose();
  }
  pick.show();
  return { dispose };
}

export function chooseAgents(
  providers: readonly Provider[], detected: ReadonlySet<ProviderId>, agents: readonly string[],
  language: Language, sink: OutputSink, accept: (agents: string[]) => void,
): vscode.Disposable {
  const pick = vscode.window.createQuickPick<AgentItem>();
  pick.canSelectMany = true;
  const auto: AgentItem = { id: 'auto', label: `$(sparkle) ${t(language, 'autoItem')}` };
  const choices = providers.map(({ id, displayName }) => ({
    id, label: displayName, description: t(language, detected.has(id) ? 'detected' : 'notDetected'),
  }));
  const items = sink.quickPickItems(pick, [auto, ...choices]);
  const selected = items.filter(({ id }) => agents.includes('auto') ? id === 'auto' : agents.includes(id));
  sink.quickPickSelection(pick, 'selectedItems', selected);
  return open(pick, (items) => accept(items.some(({ id }) => id === 'auto') ? ['auto'] : items.map(({ id }) => id)));
}

interface DetailItem extends vscode.QuickPickItem {
  key: string;
  command?: string;
}

function detailItems(monitors: readonly ProviderMonitor[], language: Language, now: number): DetailItem[] {
  const items: DetailItem[] = [];
  for (const { provider, state } of monitors) {
    items.push({ key: provider.id, kind: vscode.QuickPickItemKind.Separator, label: provider.displayName });
    if (state.kind === 'loading') items.push({ key: provider.id + '.status', label: t(language, 'loading', provider.displayName) });
    if (state.kind === 'error') {
      items.push({ key: provider.id + '.status', label: errorLabel(state.error, language), description: errorHint(provider, state.error, language) });
    }
    if (state.kind === 'ok') {
      for (const window of orderedWindows(state.snapshot.windows)) {
        items.push({
          key: provider.id + '.' + window.id,
          label: t(language, 'details.window', window.label, remainingPercent(window.usedPercent)),
          description: resetTime(window, now, language),
        });
      }
    }
  }
  const actions = [['refresh', 'refresh'], ['selectAgents', 'checklist'], ['openSettings', 'gear']] as const;
  for (const [command, icon] of actions) items.push({ key: command, label: `$(${icon}) ${t(language, command)}`, command: `agentBattery.${command}` });
  return items;
}

export function showDetails(
  current: () => { monitors: ProviderMonitor[]; language: Language; now: number },
  sink: OutputSink,
  subscribe: (listener: () => void) => () => void,
): vscode.Disposable {
  const pick = vscode.window.createQuickPick<DetailItem>();
  const update = () => {
    const key = pick.activeItems?.[0]?.key;
    const { monitors, language, now } = current();
    const items = sink.quickPickItems(pick, detailItems(monitors, language, now));
    const active = items.find(item => item.key === key);
    if (active) sink.quickPickSelection(pick, 'activeItems', [active]);
  };
  update();
  const unsubscribe = subscribe(update);
  return open(pick, ([item]) => {
    if (item?.command) void vscode.commands.executeCommand(item.command);
  }, unsubscribe);
}
