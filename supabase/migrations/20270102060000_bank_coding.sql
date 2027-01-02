-- Owner drafts stay separate from imported data, expenses and job actuals.
create table plaid_private.coding (
  company_id uuid not null references public.companies,
  entry text not null,
  revision integer not null check (revision > 0),
  category text not null check (length(category) <= 80),
  job_id text,
  code_id text,
  changed_by uuid not null,
  changed_at timestamptz not null default now(),
  primary key(company_id,entry,revision)
);
revoke all on plaid_private.coding from public,anon,authenticated,service_role;

create function public.bank_coding(company uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if public.banking_access(company) is distinct from 'owner' then raise exception 'Owner required'; end if;
  return (select coalesce(jsonb_object_agg(entry,jsonb_build_object(
    'category',category,'job',job_id,'code',code_id,'revision',revision)), '{}')
    from (select distinct on (entry) * from plaid_private.coding
      where company_id=company order by entry,revision desc) latest);
end $$;

create function public.save_bank_coding(company uuid, entry_key text, label text, job text, code text, expected integer)
returns integer language plpgsql security definer set search_path='' as $$
begin
  if public.banking_access(company) is distinct from 'owner' then raise exception 'Owner required'; end if;
  -- Use the same opaque key as the register. Reject ambiguous environment matches.
  if (select count(*) from plaid_private.transactions t where t.company_id=company
      and not t.pending and not t.removed and
      encode(sha256(convert_to(jsonb_build_array(t.name,t.transaction_id)::text,'UTF8')),'hex')=entry_key) <> 1
    then raise exception 'Posted transaction required'; end if;
  if job is not null and not exists(select from public.records r where r.company_id=company and r.collection='jobs' and r.id=job)
    then raise exception 'Unknown job'; end if;
  if code is not null and not exists(select from public.records r where r.company_id=company and r.collection='costCodes' and r.id=code)
    then raise exception 'Unknown cost code'; end if;
  if expected is distinct from (select coalesce(max(revision),0) from plaid_private.coding where company_id=company and entry=entry_key)
    then raise exception 'Refresh before editing'; end if;
  insert into plaid_private.coding(company_id,entry,revision,category,job_id,code_id,changed_by)
    values(company,entry_key,expected+1,btrim(label),job,code,auth.uid());
  return expected+1;
exception when unique_violation then raise exception 'Refresh before editing';
end $$;
revoke all on function public.bank_coding(uuid),public.save_bank_coding(uuid,text,text,text,text,integer) from public,anon,service_role;
grant execute on function public.bank_coding(uuid),public.save_bank_coding(uuid,text,text,text,text,integer) to authenticated;
