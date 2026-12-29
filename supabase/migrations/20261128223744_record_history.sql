-- History: every version of every record.
--
-- A trigger on records adds a row to record_history for each insert, update and delete,
-- keeping the record before and after, who made the change and through which OAuth client
-- (from the token, so the client cannot set it). An update that changes only `sort`
-- (reordering a list) is not history.
--
-- save_records() writes one change in one transaction and labels it: the `change` it is given
-- ({ id, description, ...anything else the client reports }) reaches the trigger through a
-- transaction-local setting. Writes that don't go through it (the app before this change, the
-- dashboard) are still recorded, with no description and a change id made from the
-- transaction id.
--
-- history_clients() names the OAuth clients (agents, the CLI) in a company's history, read
-- from auth.oauth_clients when history is read. Saving never touches the auth schema.
--
-- Additive: records gets no new columns, and plain upserts into records keep working.

create table public.record_history (
  seq bigint generated always as identity primary key,
  company_id uuid not null references public.companies on delete cascade,
  collection text not null,
  record_id text not null,
  op text not null check (op in ('insert', 'update', 'delete')),
  before jsonb,
  after jsonb,
  at timestamptz not null default now(),
  by uuid,
  client_id text,
  auth_session text,
  change_id text not null,
  description text,
  -- What the client says about the change besides its id and description (tool, reason, ...).
  context jsonb
);
create index record_history_record on public.record_history (company_id, collection, record_id, seq desc);
create index record_history_recent on public.record_history (company_id, seq desc);
create index record_history_change on public.record_history (company_id, change_id);

create function public.record_history_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  change jsonb := nullif(current_setting('buildtrack.change', true), '')::jsonb;
  company uuid := coalesce(new.company_id, old.company_id);
begin
  if tg_op = 'UPDATE' and new.data is not distinct from old.data then return null; end if;
  -- Deleting a company deletes its records after the company row is gone.
  if tg_op = 'DELETE' and not exists (select 1 from public.companies c where c.id = company) then return null; end if;
  insert into public.record_history
    (company_id, collection, record_id, op, before, after, by, client_id, auth_session, change_id, description, context)
  values (
    company, coalesce(new.collection, old.collection), coalesce(new.id, old.id), lower(tg_op),
    case when tg_op <> 'INSERT' then old.data end,
    case when tg_op <> 'DELETE' then new.data end,
    auth.uid(), auth.jwt() ->> 'client_id', auth.jwt() ->> 'session_id',
    coalesce(change ->> 'id', 'tx' || txid_current()),
    change ->> 'description',
    nullif(change - 'id' - 'description', '{}'::jsonb)
  );
  return null;
end;
$$;
create trigger records_history after insert or update or delete on public.records
  for each row execute function public.record_history_write();

alter table public.record_history enable row level security;
create policy "Company can read its history" on public.record_history
  for select to authenticated using (public.is_company_member(company_id));

-- Security invoker: the access rules on records apply to every row it writes or deletes, and
-- one refused row fails the whole change.
create function public.save_records(company uuid, change jsonb, upserts jsonb default '[]', deletes jsonb default '[]')
returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if jsonb_typeof(change) is distinct from 'object' then
    raise exception 'change must be an object like {"id": "...", "description": "..."}';
  end if;
  perform set_config('buildtrack.change', change::text, true);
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

-- No rows, rather than an error, when the auth schema can't be read: history then says
-- "An agent".
create function public.history_clients(company uuid)
returns table (client_id text, name text, uri text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_company_member(company) then return; end if;
  return query
    select c.id::text, c.client_name, c.client_uri
    from auth.oauth_clients c
    where c.id::text in (
      select distinct h.client_id from public.record_history h
      where h.company_id = company and h.client_id is not null
    );
exception when insufficient_privilege or undefined_table or undefined_column then
  return;
end;
$$;

-- Supabase grants every new table, sequence and function to anon and authenticated by
-- default, so everything is revoked and only what the app needs is granted back.
revoke all on public.record_history from public, anon, authenticated;
revoke all on sequence public.record_history_seq_seq from public, anon, authenticated;
revoke all on function public.record_history_write() from public, anon, authenticated;
revoke all on function public.save_records(uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.history_clients(uuid) from public, anon, authenticated;
grant select on public.record_history to authenticated;
grant execute on function public.save_records(uuid, jsonb, jsonb, jsonb) to authenticated;
grant execute on function public.history_clients(uuid) to authenticated;
