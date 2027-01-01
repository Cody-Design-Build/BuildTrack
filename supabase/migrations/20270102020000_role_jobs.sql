-- Bind reviewed scopes to real company jobs. Deleting a job removes the
-- assignment, so reusing an ID cannot silently transfer access.
create table permissions.role_jobs (
  company_id uuid,
  role_id uuid,
  job_id text,
  collection text generated always as ('jobs'::text) stored,
  primary key (company_id, role_id, job_id),
  foreign key (company_id, role_id) references permissions.roles on delete cascade,
  foreign key (company_id, collection, job_id) references public.records on delete cascade
);
create index role_jobs_by_job on permissions.role_jobs(company_id, job_id);
revoke all on permissions.role_jobs from public, anon, authenticated, service_role;
create trigger audit_role_jobs after insert or update or delete on permissions.role_jobs
  for each row execute function permissions.log_change();

-- A deleted job may be recreated with the same ID and label before approval.
create index role_job_removals on public.record_history(company_id,seq desc)
  where collection='jobs' and op='delete';

create or replace function public.permissions_state(company uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare state jsonb; version text;
begin
  if not exists(select from public.company_members m where m.company_id=company
      and m.user_id=auth.uid() and m.role='owner') then
    raise exception 'Company owner required' using errcode='42501';
  end if;
  select jsonb_build_object(
    'jobs',coalesce((select jsonb_agg(jsonb_build_object('id',j.id,'name',coalesce(j.data->>'name',j.id)) order by j.id)
      from public.records j where j.company_id=company and j.collection='jobs'),'[]'),
    'enabled', exists(select from permissions.enforcement e where e.company_id=company),
    'actions', coalesce((select jsonb_agg(a order by resource,action) from permissions.actions a),'[]'),
    'members', coalesce((select jsonb_agg(jsonb_build_object('id',m.user_id,'email',coalesce(u.email,''),'role',m.role) order by m.user_id)
      from public.company_members m join auth.users u on u.id=m.user_id where m.company_id=company),'[]'),
    'roles', coalesce((select jsonb_agg(jsonb_build_object(
      'id',r.id,'name',r.name,
      'jobIds',coalesce((select jsonb_agg(job_id order by job_id) from permissions.role_jobs
        where company_id=company and role_id=r.id),'[]'),
      'members',coalesce((select jsonb_agg(user_id order by user_id) from permissions.assignments
        where company_id=company and role_id=r.id),'[]'),
      'grants',coalesce((select jsonb_agg(jsonb_build_object('resource',resource,'action',action,'agent',agent)
        order by resource,action) from permissions.grants where company_id=company and role_id=r.id),'[]')
      ) order by r.name) from permissions.roles r where r.company_id=company),'[]')
  ) into state;
  -- Optimistic concurrency token, including membership, catalog and operator changes.
  version := md5(state::text
    || ':' || coalesce((select max(seq)::text from permissions.audit where company_id=company),'')
    || ':' || coalesce((select max(seq)::text from public.record_history
      where company_id=company and collection='jobs' and op='delete'),''));
  return state || jsonb_build_object('revision',version,
    'audit',coalesce((select jsonb_agg(a order by a.seq desc) from (
      select seq,entity,operation,changed_at,actor,previous,replacement from permissions.audit
      where company_id=company order by seq desc limit 50) a),'[]'),
    'proposals',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'change',p.change,'expires_at',p.expires_at)
      order by p.expires_at desc) from permissions.proposals p where p.company_id=company
      and p.actor=auth.uid() and p.revision=version and p.expires_at>now()),'[]'));
end $$;

create or replace function public.propose_permissions(company uuid, revision text, change jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare state jsonb := public.permissions_state(company); result uuid; target uuid;
begin
  if state->>'revision' is distinct from revision then raise exception 'Permissions changed. Reload before reviewing.'; end if;
  target := (change->>'id')::uuid;
  if target is not null and not exists(select from permissions.roles where company_id=company and id=target) then
    raise exception 'Unknown company role';
  end if;
  if change->>'op'='delete' and target is not null then
    change := jsonb_build_object('op','delete','id',target);
  elsif change->>'op'='save' then
    if (jsonb_typeof(change->'name')='string' and length(change->>'name') between 1 and 100
        and btrim(change->>'name')=change->>'name' and change->>'name' !~ '[[:cntrl:]]'
        and change ? 'id' and jsonb_typeof(change->'members')='array'
        and jsonb_typeof(change->'grants')='array') is not true then raise exception 'Invalid role definition'; end if;
    if exists(select from permissions.roles where company_id=company and id is distinct from target
      and lower(name)=lower(change->>'name')) then raise exception 'Role name already used'; end if;
    if (select count(distinct m.user_id) from jsonb_array_elements_text(change->'members') x
        join public.company_members m on m.company_id=company and m.user_id::text=x.value)
        <> jsonb_array_length(change->'members') then raise exception 'Invalid or duplicate company member'; end if;
    if (select count(distinct (a.resource,a.action)) from jsonb_array_elements(change->'grants') g
      join permissions.actions a on a.resource=g->>'resource' and a.action=g->>'action'
      where g->>'agent' in ('disabled','review','automatic')
        and g=jsonb_build_object('resource',a.resource,'action',a.action,'agent',g->>'agent'))
        <> jsonb_array_length(change->'grants') then raise exception 'Invalid or duplicate permission'; end if;
    if change ? 'jobIds' then
      if jsonb_typeof(change->'jobIds') is distinct from 'array' then raise exception 'Invalid job list'; end if;
      if (select count(distinct j.id) from jsonb_array_elements(change->'jobIds') x
        join public.records j on j.company_id=company and j.collection='jobs' and j.id=x.value#>>'{}'
        where jsonb_typeof(x.value)='string') <> jsonb_array_length(change->'jobIds') then
        raise exception 'Invalid or duplicate company job';
      end if;
    end if;
    change := jsonb_build_object('op','save','id',target,'name',change->>'name',
      'members',change->'members','grants',change->'grants')
      || case when change ? 'jobIds' then jsonb_build_object('jobIds',change->'jobIds') else '{}'::jsonb end;
  else raise exception 'Invalid permission operation';
  end if;
  delete from permissions.proposals p where p.company_id=company and p.actor=auth.uid()
    and (p.expires_at<=now() or p.revision<>propose_permissions.revision);
  insert into permissions.proposals(company_id,actor,revision,change)
    values(company,auth.uid(),revision,change) returning id into result;
  return result;
end $$;

create or replace function public.apply_permissions(company uuid, proposal uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare pending permissions.proposals; target uuid; body jsonb;
begin
  if auth.jwt()->>'client_id' is not null or not exists(select from auth.sessions s
    where s.id::text=auth.jwt()->>'session_id' and s.user_id=auth.uid()) then
    raise exception 'Sign in directly to approve permissions' using errcode='42501';
  end if;
  -- Serialize competing approvals and keep membership stable through commit.
  perform 1 from public.companies where id=company for update;
  perform 1 from public.company_members where company_id=company order by user_id for share;
  select * into pending from permissions.proposals p where p.company_id=company
    and p.actor=auth.uid() and p.id=proposal for update;
  if not found or pending.expires_at<=clock_timestamp() then raise exception 'Proposal missing or expired'; end if;
  -- Lock selected rows before rechecking the reviewed job IDs and labels.
  perform 1 from public.records j where j.company_id=company and j.collection='jobs'
    and (pending.change->'jobIds') ? j.id order by j.id for share;
  if pending.revision<>public.permissions_state(company)->>'revision' then raise exception 'Permissions changed. Reload before reviewing.'; end if;
  body := pending.change;
  target := (body->>'id')::uuid;
  if body->>'op'='delete' then
    delete from permissions.roles where company_id=company and id=target;
  else
    if target is null then
      insert into permissions.roles(company_id,name) values(company,body->>'name') returning id into target;
    else
      update permissions.roles set name=body->>'name' where company_id=company and id=target and name<>body->>'name';
    end if;
    -- Older clients omit jobIds. Only an explicit list replaces a role's scope.
    if body ? 'jobIds' then
      delete from permissions.role_jobs where company_id=company and role_id=target
        and not ((body->'jobIds') ? job_id);
      insert into permissions.role_jobs(company_id,role_id,job_id)
        select company,target,value from jsonb_array_elements_text(body->'jobIds') on conflict do nothing;
    end if;
    delete from permissions.assignments where company_id=company and role_id=target
      and not ((body->'members') ? user_id::text);
    insert into permissions.assignments(company_id,role_id,user_id)
      select company,target,value::uuid from jsonb_array_elements_text(body->'members') on conflict do nothing;
    delete from permissions.grants g where company_id=company and role_id=target
      and not exists(select from jsonb_array_elements(body->'grants') v where
        v->>'resource'=g.resource and v->>'action'=g.action);
    insert into permissions.grants as g(company_id,role_id,resource,action,agent)
      select company,target,resource,action,agent from jsonb_to_recordset(body->'grants')
        as x(resource text,action text,agent permissions.agent_mode)
      on conflict (company_id,role_id,resource,action) do update set agent=excluded.agent where g.agent<>excluded.agent;
  end if;
  delete from permissions.proposals where id=proposal;
end $$;
