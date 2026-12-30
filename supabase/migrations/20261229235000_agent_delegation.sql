-- OAuth clients may use the caller's enabled workspace for delegation.
-- Keep workspace_access() and browser-only management RPCs unchanged.
create function public.agent_delegation_access()
returns table (company_id uuid, user_id uuid)
language sql stable security definer set search_path = '' as $$
  select m.company_id, m.user_id from public.company_members m
  where m.user_id = auth.uid() and m.workspace_enabled
    and auth.jwt() ->> 'client_id' is not null
    and exists (select 1 from auth.sessions s
                where s.user_id = m.user_id and s.id::text = auth.jwt() ->> 'session_id');
$$;

revoke all on function public.agent_delegation_access() from public, anon;
grant execute on function public.agent_delegation_access() to authenticated;
