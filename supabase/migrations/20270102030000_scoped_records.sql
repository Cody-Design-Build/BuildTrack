-- Selection belongs to the role granting the action. Never combine a job on one
-- role with an unrelated grant from another role.
insert into permissions.actions(resource,action)
select unnest(array['jobs','tasks','bills','invoices','budgets','budgetLines',
  'expenses','payments','scheduleEntries','notes']), 'read_assigned';
insert into permissions.actions values ('jobs','update_assigned'),('tasks','update_assigned'),
  ('jobs.financials','read'),('jobs.financials','update'),('accounts.sensitive','read');

create function permissions.job_action(company uuid, kind text, operation text, job text)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select from permissions.assignments a join permissions.grants g using(company_id,role_id)
    where a.company_id=company and a.user_id=auth.uid() and g.resource=kind
      and (g.action=operation or (g.action=operation||'_assigned' and exists (
        select from permissions.role_jobs j where j.company_id=a.company_id
          and j.role_id=a.role_id and j.job_id=job)))
  )
$$;
revoke all on function permissions.job_action(uuid,text,text,text) from public,anon,authenticated,service_role;

-- A definer lookup for budget parents avoids recursive RLS. Never return parent data.
create or replace function public.can_read_record(company uuid, kind text, key text, payload jsonb)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare parent text;
begin
  if not public.record_access_mode(company) then return true; end if;
  if auth.jwt()->>'client_id' is not null or not public.is_company_member(company)
    or coalesce(payload->>'privateFor','')<>'' then return false; end if;
  case kind
    when '$meta' then return key='plugins';
    when '$schema','preferences','backupCheckpoints' then return false;
    when 'jobs' then
      return permissions.job_action(company,'jobs','read',key)
        and permissions.job_action(company,'jobs.financials','read',null);
    when 'accounts' then
      return permissions.job_action(company,'accounts','read',null)
        and permissions.job_action(company,'accounts.sensitive','read',null);
    when 'links' then
      return payload->>'type' in ('jobs.participant','projects.participant','contacts.membership')
        and permissions.job_action(company,split_part(key,':',1),'read',null)
        and permissions.job_action(company,payload#>>'{from,collection}','read',payload#>>'{from,id}')
        and permissions.job_action(company,payload#>>'{to,collection}','read',payload#>>'{to,id}');
    else null;
  end case;
  if permissions.job_action(company,kind,'read',null) then return true; end if;
  case kind
    when 'budgetLines' then
      select data->>'jobId' into parent from public.records where company_id=company
        and collection='budgets' and id=payload->>'budgetId';
      if not permissions.job_action(company,'budgets','read',parent) then return false; end if;
    when 'notes' then
      -- Multi-target notes may include a second job, party or document.
      if jsonb_typeof(payload->'about') is distinct from 'array' then return false; end if;
      if jsonb_array_length(payload->'about')<>1 or payload#>>'{about,0,collection}' is distinct from 'jobs'
        then return false; end if;
      parent := payload#>>'{about,0,id}';
    when 'tasks','bills','invoices','expenses','payments','scheduleEntries','budgets' then
      parent := payload->>'jobId';
    else return false;
  end case;
  return parent is not null and permissions.job_action(company,kind,'read',parent);
end $$;

-- A restricted user without field access cannot select the original JSON through
-- records, history or realtime. Browser snapshots get a narrower projection.
create function public.scoped_jobs(company uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'sort',r.sort,'data',
    case when permissions.job_action(company,'jobs.financials','read',null) then r.data
      else r.data - '{total,projectedCost}'::text[] end) order by r.sort,r.id),'[]')
  from public.records r where r.company_id=company and r.collection='jobs'
    and public.record_access_mode(company) and auth.jwt()->>'client_id' is null
    and coalesce(r.data->>'privateFor','')=''
    and permissions.job_action(company,'jobs','read',r.id)
$$;
create function public.scoped_accounts(company uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'sort',r.sort,'data',
    case when permissions.job_action(company,'accounts.sensitive','read',null) then r.data
      else r.data - '{taxId,taxIdType,bankRoutingNumber,bankAccountNumber}'::text[] end)
    order by r.sort,r.id),'[]')
  from public.records r where r.company_id=company and r.collection='accounts'
    and public.record_access_mode(company) and auth.jwt()->>'client_id' is null
    and coalesce(r.data->>'privateFor','')=''
    and permissions.job_action(company,'accounts','read',null)
$$;
revoke all on function public.scoped_jobs(uuid),public.scoped_accounts(uuid) from public,anon,service_role;
grant execute on function public.scoped_jobs(uuid),public.scoped_accounts(uuid) to authenticated;

-- Assignments can change. Only expose history for broad readers, never infer
-- historical parentage from today's budget/job relationship.
create policy broad_history on public.record_history as restrictive for select to authenticated
  using (not public.record_access_mode(company_id) or
    public.business_access(company_id,collection,'read')->>'allowed'='true');

-- Raw job writes cannot merge protected fields. Route them through the checked operation.
-- Tasks use ordinary RLS, including both source and destination job checks.
create function public.task_update_allowed(company uuid, job text) returns boolean
language sql stable security definer set search_path='' as $$
  select permissions.job_action(company,'tasks','update',job)
$$;
revoke all on function public.task_update_allowed(uuid,text) from public,anon,service_role;
grant execute on function public.task_update_allowed(uuid,text) to authenticated;
alter policy scoped_insert on public.records with check (
  not public.record_access_mode(company_id) or (collection='tasks'
    and public.can_read_record(company_id,collection,id,data)
    and (public.business_access(company_id,'tasks','create')->>'allowed'='true'
      or public.task_update_allowed(company_id,data->>'jobId'))));
alter policy scoped_update on public.records using (
  not public.record_access_mode(company_id) or (collection='tasks'
    and public.can_read_record(company_id,collection,id,data)
    and public.task_update_allowed(company_id,data->>'jobId')))
  with check (not public.record_access_mode(company_id) or (collection='tasks'
    and public.can_read_record(company_id,collection,id,data)
    and public.task_update_allowed(company_id,data->>'jobId')));

create function public.save_scoped_job(company uuid, item jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare
  field_name text;
  prior jsonb;
  incoming jsonb := item->'data';
  target text := item->>'id';
  fields text[] := array['total','projectedCost'];
  financial boolean := permissions.job_action(company,'jobs.financials','read',null)
    and permissions.job_action(company,'jobs.financials','update',null);
begin
  if not public.record_access_mode(company) or auth.jwt()->>'client_id' is not null
    or not permissions.job_action(company,'jobs','read',target)
    or target is null or incoming->>'id' is distinct from target
    or coalesce(incoming->>'privateFor','')<>'' then
    raise exception 'Job access denied' using errcode='42501';
  end if;
  select data into prior from public.records where company_id=company and collection='jobs'
    and id=target for update;
  if found then
    if not permissions.job_action(company,'jobs','update',target)
       or coalesce(prior->>'privateFor','')<>'' then
      raise exception 'Job update denied' using errcode='42501';
    end if;
    foreach field_name in array fields loop
      if not (incoming ? field_name) and prior ? field_name then
        incoming := incoming || jsonb_build_object(field_name,prior->field_name);
      elsif not financial and incoming ? field_name and
        (not permissions.job_action(company,'jobs.financials','read',null)
         or incoming->field_name is distinct from prior->field_name) then
        raise exception 'Financial update denied' using errcode='42501';
      end if;
    end loop;
    update public.records set data=incoming,sort=coalesce((item->>'sort')::float8,sort),
      origin=item->>'origin' where company_id=company and collection='jobs' and id=item->>'id';
  else
    if not permissions.job_action(company,'jobs','create',null) then
      raise exception 'Create permission required' using errcode='42501';
    end if;
    if not financial and incoming ?| fields then raise exception 'Financial update denied' using errcode='42501'; end if;
    insert into public.records(company_id,collection,id,data,sort,origin)
      values(company,'jobs',target,'{"total":0,"projectedCost":0}'::jsonb || incoming,
        coalesce((item->>'sort')::float8,0),item->>'origin');
  end if;
end $$;
revoke all on function public.save_scoped_job(uuid,jsonb) from public,anon,service_role;
grant execute on function public.save_scoped_job(uuid,jsonb) to authenticated;

create or replace function public.save_records_v2(company uuid, change jsonb, upserts jsonb default '[]', deletes jsonb default '[]')
returns void
language plpgsql security invoker set search_path = '' as $$
declare item jsonb;
begin
  -- RLS silently skips forbidden deletes. Reject the entire RPC instead.
  if public.record_access_mode(company) and jsonb_array_length(deletes) > 0 then
    raise exception 'Delete permission required' using errcode='42501';
  end if;
  if jsonb_typeof(change) is distinct from 'object' then
    raise exception 'change must be an object like {"id": "...", "description": "..."}';
  end if;
  perform set_config('buildtrack.change', change::text, true);
  if public.record_access_mode(company) then
    for item in select value from jsonb_array_elements(upserts) where value->>'collection'='jobs' loop
      perform public.save_scoped_job(company,item);
    end loop;
    select coalesce(jsonb_agg(value),'[]') into upserts from jsonb_array_elements(upserts)
      where value->>'collection' is distinct from 'jobs';
  end if;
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
