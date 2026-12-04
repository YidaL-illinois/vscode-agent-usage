import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readCredentials } from './auth';
import { parseUsage, SchemaError } from './parse';
import { fetchUsage } from './usageClient';
import type { Provider, ProviderResult, UsageWindow } from '../../core/types';

export function createCodexProvider(read = readCredentials, request = fetchUsage): Provider {
  return {
    id: 'codex',
    shortLabel: 'C',
    iconId: 'ab-agent-codex',
    displayName: 'Codex',
    async detect({ settings }) {
      try {
        return (await stat(join(settings.codexHome, 'auth.json'))).isFile();
      } catch {
        return false;
      }
    },
    async fetch({ settings, userAgent, now, registerSecret, reportAccount }, signal): Promise<ProviderResult> {
      let accountKey: string | undefined;
      let http: { status: number; ms: number } | undefined;
      try {
        const credentials = await read(settings.codexHome, signal);
        signal.throwIfAborted();
        switch (credentials.kind) {
          case 'not_logged_in':
          case 'corrupt':
            return { kind: 'error', error: 'not_logged_in', transient: false, detail: credentials.detail };
          case 'api_key':
            return { kind: 'error', error: 'unsupported_auth', transient: false };
          case 'keyring':
            return {
              kind: 'error', error: 'credential_unavailable', transient: false,
              detail: `cli_auth_credentials_store = "${credentials.store}"`,
            };
        }

        accountKey = credentials.accountId ?? `token:${credentials.accessToken}`;
        registerSecret(accountKey);
        registerSecret(credentials.accessToken);
        reportAccount(accountKey);
        const outcome = await request(credentials, { userAgent, signal });
        if (!outcome.ok) {
          return {
            kind: 'error', accountKey, detail: outcome.message,
            error: outcome.kind === 'auth' ? 'auth_expired' : outcome.kind === 'network' ? 'network' : 'api_error',
            transient: outcome.kind === 'network' || outcome.kind === 'transient_http',
            http: { status: outcome.status, ms: outcome.ms },
          };
        }

        http = { status: outcome.status, ms: outcome.ms };
        const { primary, secondary, plan, fieldNames, ...snapshot } = parseUsage(outcome.body, now());
        const windows: UsageWindow[] = [];
        for (const [id, window] of Object.entries({ primary, secondary })) {
          if (!window) continue;
          const { usedPercent, windowSeconds, resetAt, label } = window;
          windows.push({ id, usedPercent, windowSeconds, resetAt, label });
        }
        return {
          kind: 'ok', accountKey, http,
          snapshot: { ...snapshot, windows, plan, fieldNames },
        };
      } catch (error) {
        if (signal.aborted) return { kind: 'error', error: 'network', detail: '已取消', transient: true, accountKey };
        return {
          kind: 'error', error: 'api_error', transient: false, accountKey, http,
          detail: error instanceof SchemaError ? error.message : undefined,
        };
      }
    },
    watchTargets: ({ settings }) => [{ dir: settings.codexHome, file: 'auth.json' }],
    errorHintKey(error) {
      return error === 'network' || error === 'api_error' ? `hint.${error}` : `hint.codex.${error}`;
    },
  };
}

export const codexProvider = createCodexProvider();
