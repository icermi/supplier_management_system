-- The Admin account endpoint uses the server role for profile lookup,
-- permission updates, and cleanup. Keep browser access governed by RLS.
grant select, update, delete on table public.app_profiles to service_role;
