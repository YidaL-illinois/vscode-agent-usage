import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';

export const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';
export const DEFAULT_TIMEOUT_MS = 15_000;
export const MAX_RESPONSE_BYTES = 256 * 1024;

type FailureKind = 'auth' | 'network' | 'transient_http' | 'http' | 'schema';
type Result =
  | { ok: true; status: number; body: unknown }
  | { ok: false; kind: FailureKind; status?: number; message: string };

export type FetchOutcome = Result & { ms: number };

interface FetchOptions {
  userAgent: string;
  timeoutMs?: number;
  maxBytes?: number;
  request?: (url: string, options: RequestOptions, callback: (response: IncomingMessage) => void) => ClientRequest;
  url?: string;
  // The caller must use this signal exclusively for this request so other listeners cannot block the abort event.
  signal?: AbortSignal;
}

function classifyStatus(status: number): FailureKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429 || status >= 500) return 'transient_http';
  return 'http';
}

function safeErrorCode(error: unknown): string | undefined {
  try {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

function destroy(resource: ClientRequest | IncomingMessage | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Keep cleaning up and settle even if a transport throws during teardown.
  }
}

export function fetchUsage(
  creds: { accessToken: string; accountId?: string },
  options: FetchOptions,
): Promise<FetchOutcome> {
  const start = performance.now();
  return new Promise((resolve) => {
    let client: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    let timer: NodeJS.Timeout | undefined;
    let finished = false;

    function finish(result: Result): void {
      if (finished) return;
      finished = true;
      options.signal?.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      if (!result.ok) {
        destroy(response);
        destroy(client);
      }
      resolve({ ...result, ms: Math.round(performance.now() - start) });
    }

    function fail(kind: FailureKind, message: string, status?: number): void {
      finish(status === undefined ? { ok: false, kind, message } : { ok: false, kind, status, message });
    }

    function onAbort(): void {
      fail('network', '已取消');
    }

    function onError(error?: unknown): void {
      fail('network', safeErrorCode(error) ?? '请求失败');
    }

    function readResponse(incoming: IncomingMessage, maxBytes: number): void {
      try {
        incoming.once('close', () => {
          if (finished) return;
          try {
            fail('network', safeErrorCode(incoming.errored) ?? '连接中断');
          } catch {
            onError();
          }
        });

        const status = incoming.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          fail(classifyStatus(status), `HTTP ${status}`, status);
          return;
        }

        const chunks: Buffer[] = [];
        let length = 0;
        incoming.on('data', (chunk: Buffer) => {
          if (finished) return;
          try {
            length += chunk.length;
            if (length > maxBytes) {
              fail('schema', '响应超过 256 KB', status);
              return;
            }
            chunks.push(chunk);
          } catch {
            onError();
          }
        });
        incoming.once('end', () => {
          if (finished) return;
          try {
            const text = Buffer.concat(chunks, length).toString('utf8');
            let body: unknown;
            try {
              body = JSON.parse(text);
            } catch {
              fail('schema', '响应不是合法的 JSON', status);
              return;
            }
            finish({ ok: true, status, body });
          } catch {
            onError();
          }
        });
      } catch {
        onError();
      }
    }

    try {
      const {
        userAgent,
        timeoutMs = DEFAULT_TIMEOUT_MS,
        maxBytes = MAX_RESPONSE_BYTES,
        request = httpsRequest,
        url = USAGE_URL,
      } = options;
      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => fail('network', '请求超时（15 秒）'), timeoutMs);
      const headers: Record<string, string> = {
        Authorization: `Bearer ${creds.accessToken}`,
        Accept: 'application/json',
        'User-Agent': userAgent,
      };
      if (creds.accountId) headers['ChatGPT-Account-Id'] = creds.accountId;

      try {
        client = request(url, { method: 'GET', headers }, (incoming) => {
          response = incoming;
          try {
            incoming.on('error', onError);
            if (finished) destroy(incoming);
            // An injected request can supply the response before returning the client.
            else if (client) readResponse(incoming, maxBytes);
          } catch {
            onError();
          }
        });
      } catch (error) {
        onError(error);
        return;
      }
      client.on('error', onError);
      if (finished) {
        destroy(client);
        return;
      }
      if (response) readResponse(response, maxBytes);
      if (!finished) client.end();
    } catch {
      onError();
    }
  });
}
