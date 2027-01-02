-- Run as the database operator with psql -v company=... . No user impersonation.
-- One row per membership. This is a grant inventory, not an access decision.
with target as (select :'company'::uuid as company_id),
members as (
  select m.*, u.email_confirmed_at is not null as confirmed
  from target join public.company_members m using (company_id)
  join auth.users u on u.id=m.user_id
)
select m.user_id, m.role, m.workspace_enabled, m.confirmed,
  exists(select from members where role='owner' and confirmed) as confirmed_owner_present,
  exists(select from permissions.enforcement where company_id=m.company_id) as enforced,
  coalesce(array_agg(distinct r.name order by r.name) filter (where r.id is not null),'{}') as roles,
  count(g.action)::int as grant_count,
  coalesce(array_agg(distinct g.resource order by g.resource)
    filter (where g.action='read'),'{}') as unscoped_reads,
  coalesce(bool_or(g.action like '%\_assigned' and not exists (
    select from permissions.role_jobs j where j.company_id=r.company_id and j.role_id=r.id
  )),false) as empty_job_scope,
  count(distinct g.resource) filter (where g.action='read'
    and g.resource in ('banking.accounts','banking.transactions'))=2 as paired_bank_grants
from members m
left join permissions.assignments a using (company_id,user_id)
left join permissions.roles r on r.company_id=a.company_id and r.id=a.role_id
left join permissions.grants g on g.company_id=r.company_id and g.role_id=r.id
group by m.company_id,m.user_id,m.role,m.workspace_enabled,m.confirmed
order by m.user_id;
