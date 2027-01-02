-- Resolve Agent modes only on roles covering this row. Strictest applicable mode wins.
create function permissions.agent_job_mode(company uuid, kind text, operation text, job text)
returns permissions.agent_mode language sql stable set search_path='' as $$
  select coalesce(min(g.agent),'disabled')
  from permissions.assignments a join permissions.grants g using(company_id,role_id)
  where a.company_id=company and a.user_id=auth.uid() and g.resource=kind
    and (g.action=operation or (g.action=operation||'_assigned' and exists(
      select from permissions.role_jobs j where j.company_id=a.company_id
        and j.role_id=a.role_id and j.job_id=job)))
$$;
revoke all on function permissions.agent_job_mode(uuid,text,text,text) from public,anon,authenticated,service_role;

-- The hosted supervisor owns review cards. No caller, company, or role override.
-- Even a direct caller setting reviewed cannot exceed their own record grants.
create function public.agent_records(company uuid, kind text, args jsonb, reviewed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  item public.records%rowtype;
  scope text;
  patch jsonb;
  result jsonb;
begin
  if kind is null or kind not in ('jobs','tasks') or jsonb_typeof(args) is distinct from 'object'
    or not exists(select from public.restricted_workspace_access() w where w.company_id=company and w.chat)
  then raise exception 'Agent access denied' using errcode='42501'; end if;

  if not args ? 'id' then
    if args - array['search','after'] <> '{}'::jsonb then raise exception 'Invalid query'; end if;
    -- Ask before disclosing even the presence of matching rows under a reviewed grant.
    if reviewed is not true and exists(
      select from permissions.assignments a join permissions.grants g using(company_id,role_id)
      where a.company_id=company and a.user_id=auth.uid() and g.resource=kind
        and g.action in ('read','read_assigned') and g.agent='review'
    ) then return '{"review":true}'; end if;
    select coalesce(jsonb_agg(q.projection order by q.id),'[]') into result from (
      select r.id, jsonb_strip_nulls(jsonb_build_object('id',r.id,'name',r.data->>'name',
        'jobId',case when kind='tasks' then r.data->>'jobId' end,
        'due',case when kind='tasks' then r.data->>'due' end,
        'done',case when kind='tasks' and jsonb_typeof(r.data->'done')='boolean' then r.data->'done' end)) projection
      from public.records r
      where r.company_id=company and r.collection=kind and coalesce(r.data->>'privateFor','')=''
        and permissions.agent_job_mode(company,kind,'read',case when kind='jobs' then r.id else r.data->>'jobId' end) <> 'disabled'
        and r.id>coalesce(args->>'after','')
        and strpos(lower(r.data->>'name'),lower(coalesce(args->>'search','')))>0
      order by r.id limit 50
    ) q;
    return result;
  end if;

  if reviewed is not true then raise exception 'Agent change denied' using errcode='42501'; end if;
  select * into item from public.records r where r.company_id=company and r.collection=kind
    and r.id=args->>'id' for update;
  scope := case when kind='jobs' then item.id else item.data->>'jobId' end;
  if not found or coalesce(item.data->>'privateFor','')<>''
    or jsonb_typeof(args->'expectedName') is distinct from 'string'
    or item.data->'name' is distinct from args->'expectedName'
    or permissions.agent_job_mode(company,kind,'read',scope)='disabled'
    or permissions.agent_job_mode(company,kind,'update',scope)='disabled'
  then raise exception 'Agent change denied or stale' using errcode='42501'; end if;
  if kind='jobs' and args - array['id','expectedName','name']='{}'::jsonb
    and jsonb_typeof(args->'name')='string' and length(btrim(args->>'name')) between 1 and 200
    and args->>'name'=btrim(args->>'name') and args->>'name' !~ '[[:cntrl:]]' then
    patch := jsonb_build_object('name',args->>'name');
  elsif kind='tasks' and args - array['id','expectedName','jobId','done']='{}'::jsonb
    and args->>'jobId'=scope and jsonb_typeof(args->'done')='boolean'
    and jsonb_typeof(item.data->'done')='boolean' and args->'done'<>item.data->'done' then
    patch := jsonb_build_object('done',args->'done');
  else raise exception 'Agent change denied or stale' using errcode='42501'; end if;
  perform set_config('buildtrack.change',jsonb_build_object('description','Reviewed Agent change to '||kind)::text,true);
  update public.records set data=item.data||patch, origin=null
    where company_id=company and collection=kind and id=item.id;
  perform set_config('buildtrack.change','',true);
  return jsonb_build_object('id',item.id)||patch;
end $$;
revoke all on function public.agent_records(uuid,text,jsonb,boolean) from public,anon,service_role;
grant execute on function public.agent_records(uuid,text,jsonb,boolean) to authenticated;
