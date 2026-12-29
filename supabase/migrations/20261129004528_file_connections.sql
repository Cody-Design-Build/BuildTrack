-- File connections: a company's connection to its file storage (Dropbox first).
--
-- One row per company and provider. The refresh token is encrypted by the Files server
-- (AES-256-GCM, with a key only the server holds, and the company bound in) before it is
-- stored, so the row is safe for every member to read: the server reads it with the member's
-- own token and needs no Supabase secret key. key_id names the key that encrypted it, so keys
-- can be rotated.
--
-- Members read their company's row. Nobody writes the table directly: owners and admins
-- connect, choose the folders and disconnect through the three functions below.
--
-- It is its own table, not a record, so the token never reaches record_history and undo can
-- never restore it. Additive: nothing else changes.

create table public.file_connections (
  company_id uuid not null references public.companies on delete cascade,
  provider text not null check (provider in ('dropbox')),
  refresh_token text not null,
  key_id text not null,
  account_id text not null,
  account_name text not null default '',
  team_id text,
  -- the team space root, sent to Dropbox as the Dropbox-API-Path-Root header
  root_namespace text,
  -- the folders BuildTrack shows: { "jobs": { "id": "id:...", "path": "/Jobs" }, ... }
  roots jsonb not null default '{}'::jsonb check (jsonb_typeof(roots) = 'object'),
  connected_by uuid default auth.uid() references auth.users on delete set null,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, provider)
);

alter table public.file_connections enable row level security;
create policy "Members can read their company's file connections" on public.file_connections
  for select to authenticated using (public.is_company_member(company_id));

revoke all on public.file_connections from public, anon, authenticated;
grant select on public.file_connections to authenticated;

-- Connect, or reconnect. Called by the Files server as the person, after it has exchanged the
-- provider's code for a refresh token and encrypted it. Parameter names differ from the column
-- names because `provider` would be ambiguous in the on conflict clause.
create function public.connect_files(company uuid, kind text, sealed_token text, sealed_key text,
  account text, account_label text default '', team text default null, team_root text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_company_admin(company) then raise exception 'Only owners and admins can connect files'; end if;
  if coalesce(sealed_token, '') = '' or coalesce(sealed_key, '') = '' or coalesce(account, '') = '' then
    raise exception 'A connection needs a token, its key id and the account';
  end if;
  insert into public.file_connections as c
    (company_id, provider, refresh_token, key_id, account_id, account_name, team_id, root_namespace)
  values (company, kind, sealed_token, sealed_key, account, coalesce(account_label, ''), team, team_root)
  on conflict (company_id, provider) do update set
    refresh_token = excluded.refresh_token, key_id = excluded.key_id, account_id = excluded.account_id,
    account_name = excluded.account_name, team_id = excluded.team_id, root_namespace = excluded.root_namespace,
    -- another account's folder ids point nowhere, so its roots start over
    roots = case when c.account_id = excluded.account_id and c.team_id is not distinct from excluded.team_id
      then c.roots else '{}'::jsonb end,
    connected_by = auth.uid(), connected_at = now(), updated_at = now();
end;
$$;

create function public.set_file_roots(company uuid, kind text, new_roots jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_company_admin(company) then raise exception 'Only owners and admins can choose the folders'; end if;
  if jsonb_typeof(new_roots) is distinct from 'object' then raise exception 'Roots must be an object'; end if;
  update public.file_connections c set roots = new_roots, updated_at = now()
  where c.company_id = company and c.provider = kind;
  if not found then raise exception 'Not connected'; end if;
end;
$$;

create function public.disconnect_files(company uuid, kind text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_company_admin(company) then raise exception 'Only owners and admins can disconnect files'; end if;
  delete from public.file_connections c where c.company_id = company and c.provider = kind;
end;
$$;

revoke all on function public.connect_files(uuid, text, text, text, text, text, text, text),
  public.set_file_roots(uuid, text, jsonb), public.disconnect_files(uuid, text)
  from public, anon, authenticated;  -- Supabase grants new functions to anon and authenticated by default
grant execute on function public.connect_files(uuid, text, text, text, text, text, text, text),
  public.set_file_roots(uuid, text, jsonb), public.disconnect_files(uuid, text)
  to authenticated;
