import * as vscode from 'vscode';
import { t } from '../core/i18n';
import { redactExact, redactText, truncateOutput, type SecretRedactor } from '../core/redact';
import type { Language } from '../core/types';

type OutputKind = 'log' | 'clipboard' | 'markdown' | 'plain';
const withheldDebug = {
  conflict: '{"error":"debug info withheld: redaction conflict"}',
  size: '{"error":"debug info withheld: exceeds 256 KB"}',
};
type WithheldReason = keyof typeof withheldDebug;
const maxClipboardBytes = 256 * 1024;

export class OutputSink {
  constructor(private readonly redactors: () => SecretRedactor[] = () => []) {}

  finalizeOutput(text: string, kind: 'clipboard'): string | undefined;
  finalizeOutput(text: string, kind: Exclude<OutputKind, 'clipboard'>): string;
  finalizeOutput(text: string, kind: OutputKind): string | undefined {
    const marker = kind === 'markdown' ? '\\[REDACTED\\]' : '[REDACTED]';
    const redactors = this.redactors();
    const redacted = redactExact(text, redactors, marker);
    if (kind === 'clipboard' && Buffer.byteLength(redacted) > maxClipboardBytes) return undefined;
    const finalized = kind === 'clipboard' ? redacted : truncateOutput(redacted);
    // The markers themselves can recreate a registered value at the output boundary.
    return redactors.some(redactor => redactor.contains(finalized)) ? '' : finalized;
  }

  log(channel: vscode.LogOutputChannel | undefined, level: 'info' | 'warn', text: string): void {
    const finalized = this.finalizeOutput(redactText(text, this.redactors()), 'log');
    if (channel) channel[level](finalized);
    else console[level](finalized);
  }

  reportFailure(channel: vscode.LogOutputChannel | undefined, text: string): void {
    try {
      this.log(channel, 'warn', text);
    } catch {
      // The host's log channel can fail while handling another exception.
      if (channel) this.reportFailure(undefined, text);
    }
  }

  reportDebugFailure(
    channel: vscode.LogOutputChannel | undefined, language: Language, stage: 'debugBuild' | 'clipboard', error: unknown,
  ): void {
    const label = t(language, stage);
    const code = errorCode(error);
    const message = t(language, 'debugError', code ? `${label}: ${code}` : label, errorType(error));
    this.reportFailure(channel, `[agent-battery] ${message}`);
  }

  async copyDebug(
    serialized: string, channel?: vscode.LogOutputChannel, language: Language = 'en',
  ): Promise<WithheldReason | 'failed' | undefined> {
    let text = this.finalizeOutput(serialized, 'clipboard');
    let reason: WithheldReason | undefined;
    try {
      if (text === undefined) throw new RangeError();
      JSON.parse(text);
    } catch {
      reason = text === undefined ? 'size' : 'conflict';
      text = this.finalizeOutput(withheldDebug[reason], 'clipboard');
      if (text === undefined) throw new RangeError();
      JSON.parse(text);
    }
    try {
      await vscode.env.clipboard.writeText(text);
    } catch (error) {
      this.reportDebugFailure(channel, language, 'clipboard', error);
      return 'failed';
    }
    return reason;
  }

  async notify(
    level: 'info' | 'error', text: string, channel?: vscode.LogOutputChannel, language: Language = 'en',
  ): Promise<void> {
    try {
      const message = this.finalizeOutput(text, 'plain');
      if (level === 'info') await vscode.window.showInformationMessage(message);
      else await vscode.window.showErrorMessage(message);
    } catch (error) {
      this.reportFailure(channel, `[agent-battery] ${t(language, 'log.notificationError', describeFailure(error))}`);
    }
  }

  statusText(item: vscode.StatusBarItem, field: 'name' | 'text', text: string): void {
    item[field] = this.finalizeOutput(text, 'plain');
  }

  statusAccessibility(item: vscode.StatusBarItem, label: string): void {
    item.accessibilityInformation = { label: this.finalizeOutput(label, 'plain') };
  }

  statusTooltip(items: readonly vscode.StatusBarItem[], text: string, kind: 'plain' | 'markdown'): void {
    const finalized = this.finalizeOutput(text, kind);
    const tooltip = kind === 'markdown' ? new vscode.MarkdownString(finalized) : finalized;
    for (const item of items) item.tooltip = tooltip;
  }

  quickPickSelection<T extends vscode.QuickPickItem>(
    pick: vscode.QuickPick<T>, field: 'selectedItems' | 'activeItems', items: readonly T[],
  ): void {
    pick[field] = items;
  }

  quickPickItems<T extends vscode.QuickPickItem>(pick: vscode.QuickPick<T>, items: readonly T[]): readonly T[] {
    const finalized = items.map(item => ({
      ...item,
      label: this.finalizeOutput(item.label, 'plain'),
      description: item.description === undefined ? undefined : this.finalizeOutput(item.description, 'plain'),
      detail: item.detail === undefined ? undefined : this.finalizeOutput(item.detail, 'plain'),
    }));
    pick.items = finalized;
    return finalized;
  }
}

export function errorCode(error: unknown): string | undefined {
  try {
    const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
    if (typeof code === 'string' && ['EACCES', 'EPERM', 'EBUSY', 'ETIMEDOUT', 'ENOENT', 'EIO', 'EINVAL'].includes(code)) return code;
  } catch {
    // Do not trust error properties or getters from the host.
  }
}

export function errorType(error: unknown): string {
  try {
    if (error instanceof TypeError) return 'TypeError';
    if (error instanceof RangeError) return 'RangeError';
    if (error instanceof SyntaxError) return 'SyntaxError';
    if (error instanceof Error) return 'Error';
  } catch {
    // Even checking an exception's prototype can throw for a proxy.
  }
  return typeof error;
}

export function describeFailure(error: unknown): string {
  const code = errorCode(error);
  return code ? `${errorType(error)} · ${code}` : errorType(error);
}
