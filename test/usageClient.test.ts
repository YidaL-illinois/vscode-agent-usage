import { deepEqual, equal, ok } from 'node:assert/strict';
import {
  createServer, request as httpRequest, type ClientRequest, type IncomingMessage, type RequestListener, type RequestOptions, type Server,
} from 'node:http';
import { test, type TestContext } from 'node:test';
import { DEFAULT_TIMEOUT_MS, fetchUsage, MAX_RESPONSE_BYTES, USAGE_URL, type FetchOutcome } from '../src/providers/codex/usageClient';

const HOST = '127.0.0.1';
const ACCESS = 'fixture-access';
const ACCOUNT = 'fixture-account';
const EMAIL = 'fixture@example.test';
const USER_AGENT = 'my-codex-monitor/0.1.0 (vscode 1.85.0)';
const PRIVATE_BODY = JSON.stringify({ token: ACCESS, account: ACCOUNT, email: EMAIL });

function closeServer(server: Server): Promise<void> {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

async function listen(t: TestContext, handler: RequestListener): Promise<{ server: Server; url: string }> {
  const server = createServer(handler);
  t.after(() => closeServer(server));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, HOST, resolve);
  });
  const address = server.address();
  ok(address && typeof address === 'object');
  return { server, url: `http://${HOST}:${address.port}/usage` };
}

function localRequest(url: string, options: RequestOptions, callback: (response: IncomingMessage) => void) {
  const parsed = new URL(url);
  equal(parsed.protocol, 'http:');
  equal(parsed.hostname, HOST);
  return httpRequest(parsed, options, callback);
}

function captureRequest() {
  let client: ClientRequest | undefined;
  let response: IncomingMessage | undefined;
  return {
    request(url: string, options: RequestOptions, callback: (response: IncomingMessage) => void) {
      client = localRequest(url, options, (incoming) => {
        response = incoming;
        callback(incoming);
      });
      return client;
    },
    assertDestroyed() {
      equal(client?.destroyed, true, 'request must be destroyed when the result resolves');
      equal(response?.destroyed, true, 'response must be destroyed when the result resolves');
    },
  };
}

function checkFailure(result: FetchOutcome, kind: string, message: string, status?: number): void {
  if (result.ok) throw new Error('Expected a failure result');
  equal(result.kind, kind);
  equal(result.status, status);
  const serialized = JSON.stringify(result);
  for (const privateValue of [ACCESS, ACCOUNT, EMAIL]) {
    equal(serialized.includes(privateValue), false, 'Failure contains a private value');
  }
  equal(result.message, message);
  ok(Number.isInteger(result.ms) && result.ms >= 0);
}

test('uses the fixed production endpoint', () => {
  equal(USAGE_URL, 'https://chatgpt.com/backend-api/wham/usage');
});

test('uses the specified timeout and response size limit', () => {
  equal(DEFAULT_TIMEOUT_MS, 15000);
  equal(MAX_RESPONSE_BYTES, 256 * 1024);
});

test('sends GET with all request headers and parses a 200 response', async (t) => {
  const body = { plan_type: 'plus' };
  let received: { method?: string; path?: string; headers: Record<string, string | string[] | undefined> } | undefined;
  const { url } = await listen(t, (req, res) => {
    received = { method: req.method, path: req.url, headers: req.headers };
    res.end(JSON.stringify(body));
  });
  const result = await fetchUsage({ accessToken: ACCESS, accountId: ACCOUNT }, {
    userAgent: USER_AGENT, request: localRequest, url,
  });
  ok(result.ok);
  equal(result.status, 200);
  deepEqual(result.body, body);
  ok(Number.isInteger(result.ms) && result.ms >= 0);
  equal(received?.method, 'GET');
  equal(received?.path, '/usage');
  equal(received?.headers.authorization === `Bearer ${ACCESS}`, true);
  equal(received?.headers['chatgpt-account-id'] === ACCOUNT, true);
  equal(received?.headers.accept, 'application/json');
  equal(received?.headers['user-agent'], USER_AGENT);
});

test('omits the account header when accountId is absent', async (t) => {
  let sentAccount = true;
  const { url } = await listen(t, (req, res) => {
    sentAccount = 'chatgpt-account-id' in req.headers;
    res.end('{}');
  });
  ok((await fetchUsage({ accessToken: ACCESS }, { userAgent: USER_AGENT, request: localRequest, url })).ok);
  equal(sentAccount, false);
});

for (const [status, kind] of [[401, 'auth'], [403, 'auth'], [429, 'transient_http'], [503, 'transient_http'], [404, 'http']] as const) {
  test(`classifies HTTP ${status} as ${kind}`, async (t) => {
    const { url } = await listen(t, (_req, res) => {
      res.statusCode = status;
      res.end(PRIVATE_BODY);
    });
    const result = await fetchUsage({ accessToken: ACCESS, accountId: ACCOUNT }, { userAgent: USER_AGENT, request: localRequest, url });
    checkFailure(result, kind, `HTTP ${status}`, status);
  });
}

test('classifies a 200 response with invalid JSON as schema', async (t) => {
  const { url } = await listen(t, (_req, res) => res.end(`invalid JSON ${PRIVATE_BODY}`));
  const result = await fetchUsage({ accessToken: ACCESS, accountId: ACCOUNT }, { userAgent: USER_AGENT, request: localRequest, url });
  checkFailure(result, 'schema', '响应不是合法的 JSON', 200);
});

test('accepts a body at 256 KB and aborts a streaming body larger than that', async (t) => {
  const body = PRIVATE_BODY.padEnd(256 * 1024);
  const { url } = await listen(t, (req, res) => {
    if (req.url === '/usage?oversized') {
      res.write(`${body} `);
      return;
    }
    res.end(body);
  });
  const options = { userAgent: USER_AGENT, request: localRequest, url };
  const result = await fetchUsage({ accessToken: ACCESS }, options);
  ok(result.ok);
  const { request, assertDestroyed } = captureRequest();
  const oversized = await fetchUsage({ accessToken: ACCESS }, { ...options, request, url: `${url}?oversized`, timeoutMs: 1000 });
  assertDestroyed();
  checkFailure(oversized, 'schema', '响应超过 256 KB', 200);
});

test('times out if no response arrives', async (t) => {
  const { url } = await listen(t, () => {});
  const result = await fetchUsage({ accessToken: ACCESS }, { userAgent: USER_AGENT, request: localRequest, url, timeoutMs: 80 });
  checkFailure(result, 'network', '请求超时（15 秒）');
});

test('applies the same deadline while a response is actively downloading', async (t) => {
  const { url } = await listen(t, (_req, res) => {
    res.write(PRIVATE_BODY);
    const stream = setInterval(() => res.write(' '), 5);
    res.once('close', () => clearInterval(stream));
  });
  const { request, assertDestroyed } = captureRequest();
  const result = await fetchUsage({ accessToken: ACCESS }, { userAgent: USER_AGENT, request, url, timeoutMs: 80 });
  assertDestroyed();
  checkFailure(result, 'network', '请求超时（15 秒）');
});

test('reports a socket disconnect after headers and a partial body as a network failure', async (t) => {
  let disconnect: (() => void) | undefined;
  const { url } = await listen(t, (_req, res) => {
    const socket = res.socket;
    ok(socket);
    disconnect = () => socket.destroy();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"plan_type":');
  });
  const result = await fetchUsage({ accessToken: ACCESS }, {
    userAgent: USER_AGENT,
    url,
    timeoutMs: 1000,
    request: (url, options, callback) => localRequest(url, options, (incoming) => {
      incoming.once('data', () => disconnect?.());
      callback(incoming);
    }),
  });
  checkFailure(result, 'network', 'ECONNRESET');
});

test('reports a response close before end without an error code as a connection interruption', async (t) => {
  const { url } = await listen(t, (_req, res) => {
    res.write('{"plan_type":');
  });
  const result = await fetchUsage({ accessToken: ACCESS }, {
    userAgent: USER_AGENT,
    url,
    timeoutMs: 1000,
    request: (url, options, callback) => localRequest(url, options, (incoming) => {
      incoming.once('data', () => incoming.emit('close'));
      callback(incoming);
    }),
  });
  checkFailure(result, 'network', '连接中断');
});

test('returns the connection-refused code when a loopback server has closed', async (t) => {
  const { server, url } = await listen(t, (_req, res) => res.end('{}'));
  await closeServer(server);
  const result = await fetchUsage({ accessToken: ACCESS }, { userAgent: USER_AGENT, request: localRequest, url, timeoutMs: 1000 });
  checkFailure(result, 'network', 'ECONNREFUSED');
});

for (const [code, message] of [
  ['ENOTFOUND', 'ENOTFOUND'],
  ['CERT_HAS_EXPIRED', 'CERT_HAS_EXPIRED'],
  ['weird code!', '请求失败'],
]) {
  test(`handles an injected request error with code ${code}`, async (t) => {
    const { url } = await listen(t, () => {});
    const result = await fetchUsage({ accessToken: ACCESS }, {
      userAgent: USER_AGENT,
      url,
      request: (url, options, callback) => {
        const client = localRequest(url, options, callback);
        process.nextTick(() => client.emit('error', Object.assign(new Error(PRIVATE_BODY), { code })));
        return client;
      },
    });
    checkFailure(result, 'network', message);
  });
}

test('converts a synchronous request exception into a failure without echoing its contents', async () => {
  const result = await fetchUsage({ accessToken: ACCESS, accountId: ACCOUNT }, {
    userAgent: USER_AGENT,
    url: `http://${HOST}/usage`,
    request: () => { throw Object.assign(new Error(PRIVATE_BODY), { code: ACCESS }); },
  });
  checkFailure(result, 'network', '请求失败');
});

test('resolves a failure when the synchronous request exception has a throwing code getter', async () => {
  const result = await fetchUsage({ accessToken: ACCESS }, {
    userAgent: USER_AGENT,
    request: () => {
      throw { get code() { throw new Error(PRIVATE_BODY); } };
    },
  });
  checkFailure(result, 'network', '请求失败');
});

test('already aborted signal skips the transport', async () => {
  let calls = 0;
  const result = await fetchUsage({ accessToken: 'fixture' }, {
    userAgent: 'test', signal: AbortSignal.abort(),
    request() { calls++; throw new Error(); },
  });
  equal(calls, 0);
  ok(!result.ok);
  equal(result.kind, 'network');
  equal(result.message, '已取消');
});
