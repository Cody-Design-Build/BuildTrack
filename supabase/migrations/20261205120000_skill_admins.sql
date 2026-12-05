-- Company skills (collection = 'skills') are the know-how every agent in the company reads.
-- Only owners and admins may change them directly; members and agents propose changes into
-- `skillProposals` (which stays open to every member), and an owner or admin reviews the diff
-- and approves in Settings → Agents. It joins installed plugins, plugin choices, and the active
-- document template version as an admin-only record; the restrictive policies of
-- 20261128090000_plugin_admins.sql then guard it too.
--
-- Keep in step with adminOnly() in src/records.ts.

create or replace function public.is_admin_record(collection text, id text) returns boolean
  language sql immutable set search_path = ''
as $$ select collection in ('installedPlugins', 'skills') or (collection = '$meta' and id in ('plugins', 'documentBundle')) $$;

revoke all on function public.is_admin_record(text, text) from public, anon, authenticated;
grant execute on function public.is_admin_record(text, text) to authenticated;
