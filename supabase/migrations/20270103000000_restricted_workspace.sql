-- Keep workspace_access private to full-workspace workflows, including company files.
insert into permissions.actions values ('workspace.chat','use'), ('workspace.connections','use');

create function public.restricted_workspace_access()
returns table(company_id uuid, user_id uuid, chat boolean, connections boolean, provider_tools boolean)
language sql stable security definer set search_path = '' as $$
  select m.company_id, m.user_id,
    public.business_access(m.company_id,'workspace.chat','use')->>'allowed' = 'true',
    personal.decision->>'allowed' = 'true',
    personal.decision->>'agent' = 'automatic'
  from public.company_members m
  join auth.users u on u.id=m.user_id
  cross join lateral (select public.business_access(m.company_id,'workspace.connections','use') decision) personal
  where m.user_id=auth.uid() and m.workspace_enabled and u.email_confirmed_at is not null
    and public.record_access_mode(m.company_id)
    and auth.jwt()->>'client_id' is null
    and exists(select from auth.sessions s where s.user_id=m.user_id
      and s.id::text=auth.jwt()->>'session_id')
$$;
revoke all on function public.restricted_workspace_access() from public, anon, service_role;
grant execute on function public.restricted_workspace_access() to authenticated;
