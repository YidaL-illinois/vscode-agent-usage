import * as vscode from 'vscode';
import { resolveLanguage, t } from './core/i18n';
import { describeFailure, OutputSink } from './ui/outputSink';
import { migrateSettings, notifyOldExtension } from './migration';
import { AgentBattery } from './ui/agentBattery';

const sink = new OutputSink();

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  let output: vscode.LogOutputChannel | undefined;
  let extension: AgentBattery | undefined;
  try {
    output = vscode.window.createOutputChannel('Agent Battery', { log: true });
    const results = await Promise.allSettled([migrateSettings(context, output), notifyOldExtension(context.globalState, output)]);
    if (results.some(result => result.status === 'rejected')) {
      const language = resolveLanguage(vscode.workspace.getConfiguration('agentBattery').get('language'), vscode.env.language);
      sink.log(output, 'warn', `[agent-battery] ${t(language, 'log.migrationError')}`);
    }
    extension = new AgentBattery(context.extension.packageJSON.version, output);
    context.subscriptions.push(extension);
    await extension.start();
  } catch (error) {
    const failure = describeFailure(error);
    if (extension) extension.reportFailure('log.activationError', failure);
    else sink.reportFailure(output, `[agent-battery] ${t('en', 'log.activationError', failure)}`);
    try {
      if (extension) extension.dispose();
      else output?.dispose();
    } catch {
      // Failed startup can leave resources whose disposal also fails.
    }
  }
}
