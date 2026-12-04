import { homedir } from 'node:os';
import { resolve, sep } from 'node:path';

export function resolveCodexHome(
  setting: unknown,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  const configured = typeof setting === 'string' ? setting.trim() : '';
  const selected = configured || env.CODEX_HOME?.trim() || '~/.codex';
  return resolve(selected.replace(/^~(?=\/|$)/, () => home));
}

export function tildify(path: string, home: string = homedir()): string {
  const prefix = home.endsWith(sep) ? home : `${home}${sep}`;
  if (path === home) return '~';
  return path.startsWith(prefix) ? `~/${path.slice(prefix.length)}` : path;
}
