create or replace function public.is_admin_record(collection text, id text) returns boolean
  language sql immutable set search_path = ''
as $$ select collection in ('installedPlugins', 'skills') or (collection = '$meta' and id in ('plugins', 'documentBundle')) $$;

revoke all on function public.is_admin_record(text, text) from public, anon, authenticated;
grant execute on function public.is_admin_record(text, text) to authenticated;
