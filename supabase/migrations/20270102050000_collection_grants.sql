-- The action registry is installation-wide. Collection definitions and grants
-- belong to a company. Enforce this even on direct operator writes and approval.
alter table permissions.grants
  add column collection_id uuid generated always as
    (case when resource like 'custom.%' then substr(resource,8)::uuid end) stored,
  add foreign key (company_id,collection_id)
    references permissions.collections(company_id,id) on delete cascade;

-- Reject a foreign resource before storing a proposal. Use the same response
-- as an unknown action so a caller cannot discover another company's catalog.
create function permissions.check_proposed_collections() returns trigger
language plpgsql set search_path='' as $$
begin
  if exists (
    select from jsonb_array_elements(new.change->'grants') g
    where g->>'resource' like 'custom.%'
      and not exists (select from permissions.collections c
        where c.company_id=new.company_id and g->>'resource'='custom.' || c.id::text)
  ) then
    raise exception 'Invalid or duplicate permission';
  end if;
  return new;
end $$;
revoke all on function permissions.check_proposed_collections() from public,anon,authenticated,service_role;
create trigger check_proposed_collections before insert or update on permissions.proposals
  for each row execute function permissions.check_proposed_collections();

-- Scope the action list before computing the revision. Activity in another
-- company must neither show in Settings nor invalidate an approved draft here.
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
    'actions', coalesce((select jsonb_agg(
        case when c.id is null then to_jsonb(a) else to_jsonb(a) || jsonb_build_object('label',c.name) end
        order by a.resource,a.action)
      from permissions.actions a left join permissions.collections c
        on c.company_id=company and a.resource='custom.' || c.id::text
      where a.resource not like 'custom.%' or c.id is not null),'[]'),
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
