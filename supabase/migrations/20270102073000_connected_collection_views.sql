-- Shared pages keep references, never result rows or saved custom search terms.
create or replace function permissions.check_surface_sources() returns trigger
language plpgsql security definer set search_path='' as $$
declare v jsonb;
begin
  for v in select jsonb_path_query(new.definition,'strict $.** ? (@.source == "custom")', '{}', true) loop
    -- The only additional keys on a connected custom reference are its
    -- presentation (metric/table) and count. Preserve the original access gates.
    if (v - array['source','collection','title'] <> '{}'::jsonb
        and not (v - array['source','collection','title','kind','measure'] = '{}'::jsonb
          and coalesce(v->>'kind','') in ('metric','table')
          and coalesce(v->>'measure','') = 'count'))
      or jsonb_typeof(v->'title') is distinct from 'string' or length(btrim(v->>'title')) not between 1 and 80
      or not exists(select from permissions.collections c where c.company_id=new.company_id
        and c.id::text=v->>'collection' and permissions.collection_allowed(c.company_id,c.id,'read'))
      or (public.record_access_mode(new.company_id)
        and public.business_access(new.company_id,'surface.views','publish')->>'allowed' is distinct from 'true')
    then raise exception 'Custom collection publication denied' using errcode='42501'; end if;
  end loop;
  return new;
end $$;
revoke all on function permissions.check_surface_sources() from public,anon,authenticated,service_role;

-- Check complete read access for dependent totals in one round trip.
create function public.connected_read_grants(company uuid) returns text[]
language sql stable security invoker set search_path='' as $$
  select coalesce(array_agg(k),'{}'::text[])
  from unnest(array['payments','budgets','budgetLines','jobs.financials','expenses','bills','invoices','selections']) k
  where public.business_access(company,k,'read')->>'allowed'='true'
$$;
revoke all on function public.connected_read_grants(uuid) from public,anon,authenticated,service_role;
grant execute on function public.connected_read_grants(uuid) to authenticated;
