-- Only the signed-in caller's decision. Never expose feed credentials or rows.
-- The register includes account labels as well as transaction details.
create function public.banking_access(company uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
      when m.role = 'owner' then 'owner'
      when public.record_access_mode(company)
        and public.business_access(company,'banking.accounts','read')->>'allowed' = 'true'
        and public.business_access(company,'banking.transactions','read')->>'allowed' = 'true'
        then 'reader'
      else 'denied'
    end
    from public.company_members m
    join auth.users u on u.id=m.user_id
    where m.company_id=company and m.user_id=auth.uid() and m.workspace_enabled
      and u.email_confirmed_at is not null
      and auth.jwt()->>'client_id' is null
      and exists(select from auth.sessions s
        where s.user_id=m.user_id and s.id::text=auth.jwt()->>'session_id')
  ),'denied')
$$;
revoke all on function public.banking_access(uuid) from public,anon,service_role;
grant execute on function public.banking_access(uuid) to authenticated;
