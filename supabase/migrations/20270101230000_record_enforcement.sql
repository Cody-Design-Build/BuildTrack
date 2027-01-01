-- Operators activate only after staging roles. No activation via company record edits.
create table permissions.enforcement (
  company_id uuid primary key references public.companies on delete cascade
);
revoke all on permissions.enforcement from public, anon, authenticated, service_role;
create trigger audit_enforcement after insert or update or delete on permissions.enforcement
  for each row execute function permissions.log_change();

-- Owners retain their existing recovery path. Non-members never get a full snapshot.
create function public.record_access_mode(company uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not public.is_company_member(company) or (
    exists (select from permissions.enforcement e where e.company_id = company)
    and not exists (select from public.company_members m
      where m.company_id = company and m.user_id = auth.uid() and m.role = 'owner')
  )
$$;
revoke all on function public.record_access_mode(uuid) from public, anon, service_role;
grant execute on function public.record_access_mode(uuid) to authenticated;

-- Never expose a generic user-supplied resource as a privileged operation.
create function public.can_read_record(company uuid, kind text, key text, payload jsonb)
returns boolean language sql stable security invoker set search_path = '' as $$
  select case
    when not public.record_access_mode(company) then true
    when auth.jwt()->>'client_id' is not null then false
    when kind = '$meta' then key = 'plugins'
    when kind in ('$schema','preferences','backupCheckpoints') then false
    when coalesce(payload->>'privateFor','') <> '' then false
    when kind = 'links' then
      payload->>'type' in ('jobs.participant','projects.participant','contacts.membership')
      and public.business_access(company,split_part(key,':',1),'read')->>'allowed' = 'true'
      and public.business_access(company,payload#>>'{from,collection}','read')->>'allowed' = 'true'
      and public.business_access(company,payload#>>'{to,collection}','read')->>'allowed' = 'true'
    else public.business_access(company,kind,'read')->>'allowed' = 'true'
  end
$$;
revoke all on function public.can_read_record(uuid,text,text,jsonb) from public, anon, service_role;
grant execute on function public.can_read_record(uuid,text,text,jsonb) to authenticated;

create policy scoped_read on public.records as restrictive for select to authenticated
  using (public.can_read_record(company_id,collection,id,data));

-- An upsert runs INSERT checks before knowing whether the row exists. Check the
-- actual action in an AFTER trigger as well. Never turn edit_draft into raw UPDATE.
create policy scoped_insert on public.records as restrictive for insert to authenticated
  with check (not public.record_access_mode(company_id) or (
    collection in ('jobs','tasks') and public.can_read_record(company_id,collection,id,data)
    and (public.business_access(company_id,collection,'create')->>'allowed' = 'true'
      or public.business_access(company_id,collection,'update')->>'allowed' = 'true')));
create policy scoped_update on public.records as restrictive for update to authenticated
  using (not public.record_access_mode(company_id) or (
    collection in ('jobs','tasks') and public.can_read_record(company_id,collection,id,data)
    and public.business_access(company_id,collection,'update')->>'allowed' = 'true'))
  with check (not public.record_access_mode(company_id) or (
    collection in ('jobs','tasks') and public.can_read_record(company_id,collection,id,data)
    and public.business_access(company_id,collection,'update')->>'allowed' = 'true'));
create policy scoped_delete on public.records as restrictive for delete to authenticated
  using (not public.record_access_mode(company_id));

create function permissions.guard_record() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user <> 'authenticated' then return null; end if;
  if tg_op = 'UPDATE' and (old.company_id,old.collection,old.id) is distinct from
      (new.company_id,new.collection,new.id) and
      (public.record_access_mode(old.company_id) or public.record_access_mode(new.company_id)) then
    raise exception 'Cannot move a protected record' using errcode='42501';
  end if;
  if public.record_access_mode(new.company_id) then
    if tg_op = 'INSERT' and public.business_access(new.company_id,new.collection,'create')->>'allowed' is distinct from 'true' then
      raise exception 'Create permission required' using errcode='42501';
    end if;
    if new.data->>'id' is distinct from new.id then
      raise exception 'Record identity mismatch' using errcode='42501';
    end if;
  end if;
  return null;
end $$;
create trigger guard_record after insert or update on public.records
  for each row execute function permissions.guard_record();

-- History includes free-form descriptions and before/after images. Require an
-- explicit history grant and omit private, metadata and projected relationship rows.
create policy scoped_history on public.record_history as restrictive for select to authenticated
  using (not public.record_access_mode(company_id) or (
    public.business_access(company_id,'history','read')->>'allowed' = 'true'
    and collection not in ('links','jobLinks','projectLinks','memberships','$meta')
    and public.can_read_record(company_id,collection,record_id,before)
    and public.can_read_record(company_id,collection,record_id,after)));

-- Whole-company snapshots and public token administration cannot be partially filtered.
create policy scoped_shares on public.share_links as restrictive for all to authenticated
  using (not public.record_access_mode(company_id))
  with check (not public.record_access_mode(company_id));
create policy scoped_storage on storage.objects as restrictive for all to authenticated
  using (bucket_id <> 'files' or not public.record_access_mode(public.company_of_path(name)))
  with check (bucket_id <> 'files' or not public.record_access_mode(public.company_of_path(name)));

-- Agent workers and personal connections use the workspace session gate.
-- Native files and the company index inherit it through files_access().
create or replace function public.workspace_access()
returns table (company_id uuid, user_id uuid)
language sql stable security definer set search_path = '' as $$
  select m.company_id, m.user_id from public.company_members m
  where m.user_id = auth.uid() and m.workspace_enabled and not public.record_access_mode(m.company_id)
    and auth.jwt() ->> 'client_id' is null
    and exists (select 1 from auth.sessions s
                where s.user_id = m.user_id and s.id::text = auth.jwt() ->> 'session_id');
$$;

create or replace function public.agent_delegation_access()
returns table (company_id uuid, user_id uuid)
language sql stable security definer set search_path = '' as $$
  select m.company_id, m.user_id from public.company_members m
  where m.user_id = auth.uid() and m.workspace_enabled and not public.record_access_mode(m.company_id)
    and auth.jwt() ->> 'client_id' is not null
    and exists (select 1 from auth.sessions s
                where s.user_id = m.user_id and s.id::text = auth.jwt() ->> 'session_id');
$$;

create or replace function public.save_records_v2(company uuid, change jsonb, upserts jsonb default '[]', deletes jsonb default '[]')
returns void
language plpgsql security invoker set search_path = '' as $$
begin
  -- RLS silently skips forbidden deletes. Reject the entire RPC instead.
  if public.record_access_mode(company) and jsonb_array_length(deletes) > 0 then
    raise exception 'Delete permission required' using errcode='42501';
  end if;
  if jsonb_typeof(change) is distinct from 'object' then
    raise exception 'change must be an object like {"id": "...", "description": "..."}';
  end if;
  perform set_config('buildtrack.change', change::text, true);
  -- Rows without a sort keep their place (a teammate may have reordered the list).
  insert into public.records (company_id, collection, id, data, sort, origin)
    select company, x.collection, x.id, x.data, x.sort, x.origin
    from jsonb_to_recordset(upserts) as x(collection text, id text, data jsonb, sort double precision, origin text)
    where x.sort is not null
    on conflict (company_id, collection, id) do update set data = excluded.data, sort = excluded.sort, origin = excluded.origin;
  insert into public.records (company_id, collection, id, data, origin)
    select company, x.collection, x.id, x.data, x.origin
    from jsonb_to_recordset(upserts) as x(collection text, id text, data jsonb, sort double precision, origin text)
    where x.sort is null
    on conflict (company_id, collection, id) do update set data = excluded.data, origin = excluded.origin;
  delete from public.records r
    using jsonb_to_recordset(deletes) as d(collection text, id text)
    where r.company_id = company and r.collection = d.collection and r.id = d.id;
  perform set_config('buildtrack.change', '', true);
end;
$$;
create or replace function public.history_clients(company uuid)
returns table (client_id text, name text, uri text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.record_access_mode(company) then return; end if;
  return query
    select c.id::text, c.client_name, c.client_uri
    from auth.oauth_clients c
    where c.id::text in (
      select distinct h.client_id from public.record_history h
      where h.company_id = company and h.client_id is not null
    );
exception when insufficient_privilege or undefined_table or undefined_column then
  return;
end;
$$;
