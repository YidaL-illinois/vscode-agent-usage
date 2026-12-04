import * as vscode from 'vscode';
import type { RenderedStatus } from '../core/format';
import type { Provider } from '../core/types';
import type { OutputSink } from './outputSink';

export class StatusItem {
  private readonly main: vscode.StatusBarItem;
  private readonly countdown: vscode.StatusBarItem;

  constructor(provider: Provider, index: number, private readonly sink: OutputSink, disposables: vscode.Disposable[]) {
    const id = `agentBattery.${provider.id}`;
    const priority = 10000 - index * 2;
    this.main = vscode.window.createStatusBarItem(id, vscode.StatusBarAlignment.Right, priority);
    disposables.push(this.main);
    this.countdown = vscode.window.createStatusBarItem(`${id}.countdown`, vscode.StatusBarAlignment.Right, priority - 1);
    disposables.push(this.countdown);
    this.sink.statusText(this.main, 'name', `Agent Battery: ${provider.displayName}`);
    this.sink.statusText(this.countdown, 'name', `Agent Battery: ${provider.displayName} countdown`);
    this.main.command = this.countdown.command = 'agentBattery.showDetails';
  }

  apply(rendered: RenderedStatus): void {
    this.sink.statusTooltip([this.main, this.countdown], rendered.tooltip, 'markdown');
    this.sink.statusText(this.main, 'text', rendered.main);
    this.sink.statusAccessibility(this.main, rendered.accessibilityLabel);
    this.main.color = rendered.color === undefined ? undefined : new vscode.ThemeColor(rendered.color);
    this.main.show();
    this.sink.statusText(this.countdown, 'text', rendered.countdown);
    if (rendered.countdown) this.countdown.show();
    else this.countdown.hide();
  }
}
