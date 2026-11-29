-- Which version of a company's document templates documents draw with is the value
-- $meta / documentBundle. The templates are what customers are sent (proposals, contracts,
-- invoices), so only owners and admins may change it: a member, or a member's agent, may upload
-- and preview versions (the lists documentBundles and bundleFiles stay open to every member) but
-- not make one active. It joins installed plugins and plugin choices as an admin-only record; the
-- restrictive policies of 20261128090000_plugin_admins.sql then guard it too.
--
-- Keep in step with adminOnly() in src/records.ts.

create or replace function public.is_admin_record(collection text, id text) returns boolean
  language sql immutable set search_path = ''
as $$ select collection = 'installedPlugins' or (collection = '$meta' and id in ('plugins', 'documentBundle')) $$;

revoke all on function public.is_admin_record(text, text) from public, anon, authenticated;
grant execute on function public.is_admin_record(text, text) to authenticated;
