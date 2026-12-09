import { supabase, isSupabaseConfigured } from '../../../services/supabaseClient';

export async function deleteAccount(email: string): Promise<void> {
  if (!isSupabaseConfigured) throw new Error('Supabase must be configured before deleting a login.');
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) throw new Error('Sign in again before deleting an account.');

  const response = await fetch('/api/admin/accounts', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
    body: JSON.stringify({ email }),
    cache: 'no-store',
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>).error
      : null;
    throw new Error(typeof message === 'string' ? message : 'Unable to delete the account.');
  }
}
