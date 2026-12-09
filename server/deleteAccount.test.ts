import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import { accountRequestErrorHandler } from './createAccount';
import { deleteAccountHandler } from './deleteAccount';

const actorId = '11111111-1111-4111-8111-111111111111';
const targetId = '22222222-2222-4222-8222-222222222222';
const targetEmail = 'employee@mgenesis.com';
interface Options {
  actorRole?: string;
  actorEmail?: string;
  targetRole?: string;
  targetUserId?: string | null;
  targetAuthEmail?: string;
  targetIdentityLookupFail?: boolean;
  listedAuthUsers?: { id: string; email: string }[];
  authListFail?: boolean;
  authDeleteFail?: boolean;
  profileDeleteFail?: boolean;
  profileMissingAfterDelete?: boolean;
  unconfigured?: boolean;
  invalidToken?: boolean;
  unconfirmed?: boolean;
}

async function request(options: Options = {}, email = targetEmail, token: string | null = 'synthetic-token') {
  const operations: string[] = [];
  const result = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const client = createClient('https://synthetic.supabase.co', 'synthetic-server-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const target = new URL(String(url));
      const method = init?.method || 'GET';
      if (target.pathname === '/auth/v1/user') {
        operations.push('verify-token');
        return options.invalidToken
          ? result({ message: 'Invalid token' }, 401)
          : result({
            id: actorId,
            email: options.actorEmail ?? 'admin@mgenesis.com',
            email_confirmed_at: options.unconfirmed ? null : '2026-10-01T00:00:00Z',
            created_at: '2026-10-01T00:00:00Z',
            app_metadata: {},
            user_metadata: {},
          });
      }
      if (target.pathname === `/auth/v1/admin/users/${targetId}` && method === 'DELETE') {
        operations.push('delete-login');
        return options.authDeleteFail ? result({ message: 'provider error' }, 500) : result({ id: targetId });
      }
      if (target.pathname === `/auth/v1/admin/users/${targetId}` && method === 'GET') {
        operations.push('verify-target-login');
        return options.targetIdentityLookupFail
          ? result({ message: 'provider error' }, 500)
          : result({ id: targetId, email: options.targetAuthEmail ?? targetEmail });
      }
      if (target.pathname === '/auth/v1/admin/users' && method === 'GET') {
        operations.push('list-logins');
        return options.authListFail
          ? result({ message: 'provider error' }, 500)
          : result({ users: options.listedAuthUsers ?? [{ id: targetId, email: targetEmail }] });
      }
      if (target.pathname === '/rest/v1/app_profiles' && method === 'GET') {
        if (target.searchParams.get('select') === 'role,user_id') {
          operations.push('authorize-admin');
          assert.equal(target.searchParams.get('user_id'), `eq.${actorId}`);
          return result({ role: options.actorRole ?? 'Admin', user_id: actorId });
        }
        operations.push('load-target');
        assert.equal(target.searchParams.get('email'), `eq.${email.trim().toLowerCase()}`);
        return result({
          email: email.trim().toLowerCase(),
          role: options.targetRole ?? 'Employee',
          user_id: options.targetUserId === undefined ? targetId : options.targetUserId,
        });
      }
      if (target.pathname === '/rest/v1/app_profiles' && method === 'DELETE') {
        operations.push('delete-profile');
        assert.equal(target.searchParams.get('email'), `eq.${email.trim().toLowerCase()}`);
        assert.equal(target.searchParams.get('user_id'), 'is.null');
        if (options.profileDeleteFail) return result({ message: 'profile error' }, 500);
        if (options.profileMissingAfterDelete) return result(null, 406);
        return result({ email: email.trim().toLowerCase() });
      }
      throw new Error(`Unexpected provider request: ${method} ${target.pathname}`);
    } },
  });
  const app = express();
  app.delete('/api/admin/accounts', express.json({ limit: '8kb' }), deleteAccountHandler(options.unconfigured ? null : client));
  app.use('/api/admin/accounts', accountRequestErrorHandler);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const httpResponse: Response = await fetch(`http://127.0.0.1:${address.port}/api/admin/accounts`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ email }),
    });
    return { status: httpResponse.status, cache: httpResponse.headers.get('cache-control'), data: await httpResponse.json(), operations };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('Admin deletion removes the Auth identity before its unlinked access profile', async () => {
  const result = await request();
  assert.equal(result.status, 200);
  assert.deepEqual(result.operations, ['verify-token', 'authorize-admin', 'load-target', 'verify-target-login', 'delete-login', 'delete-profile']);
  assert.deepEqual(result.data, { email: targetEmail });
  assert.equal(result.cache, 'no-store');
});

test('missing, unconfirmed, non-Admin, self, and same-role accounts are not deleted', async () => {
  const scenarios: { options: Options; token?: string | null; status: number; operations: string[] }[] = [
    { options: {}, token: null, status: 401, operations: [] },
    { options: { invalidToken: true }, status: 401, operations: ['verify-token'] },
    { options: { unconfirmed: true }, status: 401, operations: ['verify-token'] },
    { options: { actorRole: 'Employee' }, status: 403, operations: ['verify-token', 'authorize-admin'] },
    { options: { actorEmail: targetEmail }, status: 403, operations: ['verify-token', 'authorize-admin', 'load-target'] },
    { options: { targetRole: 'Admin' }, status: 403, operations: ['verify-token', 'authorize-admin', 'load-target'] },
    { options: { targetUserId: null, authListFail: true }, status: 502, operations: ['verify-token', 'authorize-admin', 'load-target', 'list-logins'] },
    { options: { targetAuthEmail: 'someone.else@mgenesis.com' }, status: 409, operations: ['verify-token', 'authorize-admin', 'load-target', 'verify-target-login'] },
    { options: { targetIdentityLookupFail: true }, status: 502, operations: ['verify-token', 'authorize-admin', 'load-target', 'verify-target-login'] },
  ];
  for (const scenario of scenarios) {
    const result = await request(scenario.options, targetEmail, scenario.token === undefined ? 'synthetic-token' : scenario.token);
    assert.equal(result.status, scenario.status);
    assert.deepEqual(result.operations, scenario.operations);
  }
});

test('legacy null-linked profiles resolve by exact Auth email, or remove only a confirmed orphan profile', async () => {
  const resolved = await request({ targetUserId: null });
  assert.equal(resolved.status, 200);
  assert.deepEqual(resolved.operations.slice(-4), ['list-logins', 'verify-target-login', 'delete-login', 'delete-profile']);

  const orphaned = await request({ targetUserId: null, listedAuthUsers: [] });
  assert.equal(orphaned.status, 200);
  assert.deepEqual(orphaned.operations.slice(-2), ['list-logins', 'delete-profile']);
});

test('Auth deletion failure keeps the access profile intact', async () => {
  const result = await request({ authDeleteFail: true });
  assert.equal(result.status, 502);
  assert.deepEqual(result.operations.slice(-2), ['verify-target-login', 'delete-login']);
  assert.match(result.data.error, /could not remove the login/);
});

test('profile cleanup failures are reported after Auth deletion instead of appearing successful', async () => {
  for (const options of [{ profileDeleteFail: true }, { profileMissingAfterDelete: true }]) {
    const result = await request(options);
    assert.equal(result.status, 500);
    assert.deepEqual(result.operations.slice(-3), ['verify-target-login', 'delete-login', 'delete-profile']);
    assert.match(result.data.error, /login was removed/);
  }
});

test('missing server configuration and malformed requests fail without provider writes', async () => {
  const unavailable = await request({ unconfigured: true });
  assert.equal(unavailable.status, 503);
  assert.deepEqual(unavailable.operations, []);

  const client = createClient('https://synthetic.supabase.co', 'synthetic-server-key', {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const app = express();
  app.delete('/api/admin/accounts', express.json({ limit: '8kb' }), deleteAccountHandler(client));
  app.use('/api/admin/accounts', accountRequestErrorHandler);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    for (const email of ['', 'not-an-account@example.com', 'someone @mgenesis.com']) {
      const httpResponse: Response = await fetch(`http://127.0.0.1:${address.port}/api/admin/accounts`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer synthetic-token' },
        body: JSON.stringify({ email }),
      });
      assert.equal(httpResponse.status, 400);
      assert.equal(httpResponse.headers.get('cache-control'), 'no-store');
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
