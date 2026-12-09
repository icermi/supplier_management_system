import type { RequestHandler } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';

async function findAuthUserIdByEmail(client: SupabaseClient, email: string): Promise<string | null> {
  let page = 1;
  while (true) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error('Unable to look up the account login.');
    const user = data.users.find((candidate) => candidate.email?.toLowerCase() === email);
    if (user) return user.id;
    if (data.users.length === 1000 && data.nextPage === null) {
      throw new Error('Auth user pagination could not be verified.');
    }
    if (data.nextPage === null) return null;
    if (data.nextPage <= page) throw new Error('Auth user pagination could not be verified.');
    page = data.nextPage;
  }
}

export function deleteAccountHandler(client: SupabaseClient | null): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!token) { res.status(401).json({ error: 'Sign in again before deleting an account.' }); return; }
    if (!client) {
      res.status(503).json({ error: 'Account deletion is unavailable because the server Supabase key is missing.' }); return;
    }

    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!/^[^@\s]+@mgenesis\.com$/.test(email) || email.length > 254) {
      res.status(400).json({ error: 'Enter a valid company account email.' }); return;
    }

    try {
      const identity = await client.auth.getUser(token);
      const user = identity.data.user;
      if (identity.error || !user?.email_confirmed_at || !user.email?.toLowerCase().endsWith('@mgenesis.com')) {
        res.status(401).json({ error: 'Sign in with your confirmed company account.' }); return;
      }

      const actor = await client.from('app_profiles').select('role,user_id')
        .eq('email', user.email.toLowerCase()).eq('user_id', user.id).maybeSingle();
      if (actor.error) throw new Error('Authorization check failed.');
      if (actor.data?.role !== 'Admin') { res.status(403).json({ error: 'Only an Admin can delete accounts.' }); return; }

      const target = await client.from('app_profiles').select('email,role,user_id')
        .eq('email', email).maybeSingle();
      if (target.error) throw new Error('Target account lookup failed.');
      if (!target.data) { res.status(404).json({ error: 'The account was not found. Refresh the Users list and retry.' }); return; }
      if (email === user.email.toLowerCase() || target.data.user_id === user.id || target.data.role === actor.data.role) {
        res.status(403).json({ error: 'You cannot remove your own account or another account that shares your access level.' }); return;
      }
      let targetUserId = typeof target.data.user_id === 'string' && target.data.user_id
        ? target.data.user_id
        : null;
      if (!targetUserId) {
        try {
          targetUserId = await findAuthUserIdByEmail(client, email);
        } catch {
          res.status(502).json({ error: 'Unable to verify the account login. Nothing was removed; retry or contact the administrator.' }); return;
        }
      }

      if (targetUserId) {
        if (targetUserId === user.id) {
          res.status(403).json({ error: 'You cannot remove your own account or another account that shares your access level.' }); return;
        }
        const targetIdentity = await client.auth.admin.getUserById(targetUserId);
        if (targetIdentity.error) {
          res.status(502).json({ error: 'Unable to verify the account login. Nothing was removed; retry or contact the administrator.' }); return;
        }
        if (targetIdentity.data.user?.email?.toLowerCase() !== email) {
          res.status(409).json({ error: 'The account profile does not match its linked Supabase login. Nothing was removed; ask the identity administrator to reconcile it.' }); return;
        }

        const removed = await client.auth.admin.deleteUser(targetUserId);
        if (removed.error) {
          res.status(502).json({ error: 'Supabase could not remove the login. The account was not removed; retry or contact the administrator.' }); return;
        }
      }

      const cleanup = await client.from('app_profiles').delete()
        .eq('email', email).is('user_id', null).select('email').maybeSingle();
      if (cleanup.error || !cleanup.data) {
        res.status(500).json({ error: 'The login was removed or no longer existed, but its access profile could not be confirmed as removed. Retry; if it still fails, ask the identity administrator to reconcile the account.' }); return;
      }

      res.status(200).json({ email });
    } catch {
      res.status(502).json({ error: 'Unable to remove the account. No successful deletion was confirmed; retry or contact the administrator.' });
    }
  };
}
