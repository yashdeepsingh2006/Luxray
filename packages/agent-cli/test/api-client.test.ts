import { test, describe } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  LuxrayApiError,
  createAgentExplorationTask,
  login,
  registerAgent,
  type FetchLike,
  type RequestOptionsLike,
} from '../dist/client/luxray-api-client.js';

interface Recorded {
  url: string;
  init: RequestOptionsLike;
}

function recorder(body: unknown, status = 200): {
  fetch: FetchLike;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
      json: async () => body,
    };
  };
  return { fetch: fetchImpl, calls };
}

describe('Luxray API client', () => {
  test('login posts credentials to /v1/auth/login', async () => {
    const { fetch, calls } = recorder({
      accessToken: 'jwt',
      expiresAt: 1,
      user: { id: 'usr_1', email: 'a@b.co' },
      workspaces: [],
    });

    const result = await login(fetch, 'http://localhost:3000/', 'a@b.co', 'password123');

    assert.equal(result.accessToken, 'jwt');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, 'http://localhost:3000/v1/auth/login');
    assert.equal(calls[0]!.init.method, 'POST');
    assert.deepEqual(JSON.parse(calls[0]!.init.body ?? '{}'), {
      email: 'a@b.co',
      password: 'password123',
    });
  });

  test('login never sends legacy x-user-* headers', async () => {
    const { fetch, calls } = recorder({ accessToken: 'jwt', expiresAt: 1, user: {}, workspaces: [] });
    await login(fetch, 'http://localhost:3000', 'a@b.co', 'password123');

    const headers = calls[0]!.init.headers ?? {};
    assert.equal(headers['x-user-id'], undefined);
    assert.equal(headers['x-user-role'], undefined);
    assert.equal(headers['Authorization'], undefined);
  });

  test('registerAgent authorizes with a bearer token', async () => {
    const { fetch, calls } = recorder({ agent: { id: 'agt_1' }, token: 'lux_agt_secret' });

    const result = await registerAgent(fetch, 'http://localhost:3000', 'ws_1', 'jwt-token', {
      name: 'Laptop',
      platform: 'linux',
      arch: 'x64',
      version: '0.1.0',
    });

    assert.equal(result.token, 'lux_agt_secret');
    assert.equal(calls[0]!.url, 'http://localhost:3000/v1/workspaces/ws_1/agents/register');
    assert.equal(calls[0]!.init.headers?.['Authorization'], 'Bearer jwt-token');
  });

  test('registerAgent does not put workspaceId in the body', async () => {
    const { fetch, calls } = recorder({ agent: { id: 'agt_1' }, token: 'lux_agt_secret' });
    await registerAgent(fetch, 'http://localhost:3000', 'ws_1', 'jwt-token', {
      name: 'Laptop',
      platform: 'linux',
      arch: 'x64',
      version: '0.1.0',
    });

    const body = JSON.parse(calls[0]!.init.body ?? '{}');
    assert.equal(body.workspaceId, undefined);
    assert.equal(body.name, 'Laptop');
  });

  test('createAgentExplorationTask authenticates with the agent token and sends the scope', async () => {
    const { fetch, calls } = recorder({ task: { id: 'task_1' } });

    const result = await createAgentExplorationTask(fetch, 'http://localhost:3000/', 'lux_agt_secret', {
      startUrl: 'https://example.com/',
      jobType: 'EXPLORATION',
      scope: { allowedDomains: ['example.com'], maxPages: 10, maxDepth: 1 },
    });

    assert.equal(result.task.id, 'task_1');
    assert.equal(calls[0]!.url, 'http://localhost:3000/v1/agent/tasks/explore');
    assert.equal(calls[0]!.init.method, 'POST');
    assert.equal(calls[0]!.init.headers?.['Authorization'], 'Bearer lux_agt_secret');
    assert.deepEqual(JSON.parse(calls[0]!.init.body ?? '{}'), {
      startUrl: 'https://example.com/',
      jobType: 'EXPLORATION',
      scope: { allowedDomains: ['example.com'], maxPages: 10, maxDepth: 1 },
    });
  });

  test('surfaces the HTTP status and body on failure', async () => {
    const { fetch } = recorder('Forbidden', 403);

    await assert.rejects(
      () => registerAgent(fetch, 'http://localhost:3000', 'ws_1', 'jwt', {
        name: 'Laptop',
        platform: 'linux',
        arch: 'x64',
        version: '0.1.0',
      }),
      (err: unknown) => {
        assert.ok(err instanceof LuxrayApiError);
        assert.equal(err.status, 403);
        assert.match(err.message, /Forbidden/);
        return true;
      },
    );
  });

  test('surfaces connection failures with status 0', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error('ECONNREFUSED');
    };

    await assert.rejects(
      () => login(fetchImpl, 'http://localhost:3000', 'a@b.co', 'password123'),
      (err: unknown) => {
        assert.ok(err instanceof LuxrayApiError);
        assert.equal(err.status, 0);
        assert.match(err.message, /ECONNREFUSED/);
        return true;
      },
    );
  });
});
