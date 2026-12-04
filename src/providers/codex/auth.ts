import { constants } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_AUTH_BYTES = 1024 * 1024;

export type CredentialResult =
  | { kind: 'ok'; accessToken: string; accountId?: string }
  | { kind: 'not_logged_in'; detail: string }
  | { kind: 'keyring'; store: string }
  | { kind: 'api_key' }
  | { kind: 'corrupt'; detail: string };

function object(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function accountIdFromJwt(value: unknown): string | undefined {
  const parts = nonEmptyString(value)?.split('.');
  if (parts?.length !== 3 || !parts[0] || !/^[A-Za-z0-9_-]+$/.test(parts[1])) {
    return undefined;
  }
  try {
    const payload = object(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')));
    const auth = object(payload?.['https://api.openai.com/auth']);
    return nonEmptyString(auth?.chatgpt_account_id);
  } catch {
    return undefined;
  }
}

export function parseAuthJson(contents: string): CredentialResult {
  let auth: Record<string, unknown> | undefined;
  try {
    auth = object(JSON.parse(contents));
  } catch {
    return { kind: 'corrupt', detail: 'auth.json 不是合法的 JSON' };
  }
  if (!auth) return { kind: 'corrupt', detail: 'auth.json 顶层不是对象' };

  if (nonEmptyString(auth.auth_mode)?.toLowerCase() === 'apikey') {
    return { kind: 'api_key' };
  }
  const tokens = object(auth.tokens);
  const accessToken = nonEmptyString(tokens?.access_token);
  if (!accessToken) {
    if (nonEmptyString(auth.OPENAI_API_KEY)) return { kind: 'api_key' };
    return { kind: 'not_logged_in', detail: 'auth.json 缺少访问令牌' };
  }

  const accountId = nonEmptyString(tokens?.account_id) ?? accountIdFromJwt(tokens?.id_token);
  return accountId ? { kind: 'ok', accessToken, accountId } : { kind: 'ok', accessToken };
}

export function parseCredentialsStore(config: string): string | undefined {
  const topLevel = config.split(/^\s*\[/m, 1)[0];
  return /^\s*cli_auth_credentials_store\s*=\s*["']([A-Za-z_-]+)["']/m.exec(topLevel)?.[1].toLowerCase();
}

export async function readCredentials(codexHome: string, signal?: AbortSignal): Promise<CredentialResult> {
  signal?.throwIfAborted();
  const authPath = join(codexHome, 'auth.json');
  let file;
  try {
    // A nonblocking open lets us reject FIFOs without waiting for a writer.
    file = await open(authPath, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    signal?.throwIfAborted();
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return { kind: 'corrupt', detail: '无法读取 auth.json' };
    }
    const config = await readFile(join(codexHome, 'config.toml'), { encoding: 'utf8', signal }).catch(() => '');
    signal?.throwIfAborted();
    const store = parseCredentialsStore(config);
    if (store === 'keyring' || store === 'auto') return { kind: 'keyring', store };
    return { kind: 'not_logged_in', detail: `未找到 ${authPath}` };
  }

  try {
    signal?.throwIfAborted();
    const stat = await file.stat();
    if (!stat.isFile()) return { kind: 'corrupt', detail: 'auth.json 不是普通文件' };
    if (stat.size > MAX_AUTH_BYTES) return { kind: 'corrupt', detail: 'auth.json 超过 1 MB' };

    // Read at most one byte past the limit in case the file grows after stat.
    const buffer = Buffer.alloc(MAX_AUTH_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    signal?.throwIfAborted();
    if (length > MAX_AUTH_BYTES) return { kind: 'corrupt', detail: 'auth.json 超过 1 MB' };
    return parseAuthJson(buffer.toString('utf8', 0, length));
  } catch {
    signal?.throwIfAborted();
    return { kind: 'corrupt', detail: '无法读取 auth.json' };
  } finally {
    await file.close().catch(() => {});
  }
}
