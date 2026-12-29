alter table public.company_members add column workspace_enabled boolean not null default false;
alter table public.invites add column workspace_enabled boolean not null default false;
update public.company_members set workspace_enabled = true where role = 'owner';

create or replace function public.accept_invites() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  inv public.invites;
  target uuid;
  used integer := 0;
begin
  if not exists (select 1 from auth.users where id = auth.uid() and email_confirmed_at is not null
                 and lower(email) = public.my_email()) then return 0; end if;
  for inv in
    select * from public.invites
    where email = public.my_email() and used_at is null and expires_at > now()
    order by created_at
    for update
  loop
    target := inv.company_id;
    if target is null then
      insert into public.companies (name) values (inv.company_name) returning id into target;
    end if;
    insert into public.company_members (company_id, user_id, role, workspace_enabled)
    values (target, auth.uid(), inv.role, inv.role = 'owner' or inv.workspace_enabled)
    on conflict do nothing;
    update public.invites set used_at = now(), used_by = auth.uid() where id = inv.id;
    used := used + 1;
  end loop;
  return used;
end;
$$;

create function public.workspace_access()
returns table (company_id uuid, user_id uuid)
language sql stable security definer set search_path = '' as $$
  select m.company_id, m.user_id from public.company_members m
  where m.user_id = auth.uid() and m.workspace_enabled
    and auth.jwt() ->> 'client_id' is null
    and exists (select 1 from auth.sessions s
                where s.user_id = m.user_id and s.id::text = auth.jwt() ->> 'session_id');
$$;

create function public.workspace_team(company uuid)
returns table (user_id uuid, email text, role text, since timestamptz, pending boolean, expires_at timestamptz, workspace_enabled boolean)
language sql stable security invoker set search_path = '' as $$
  select t.*, coalesce(m.workspace_enabled, i.workspace_enabled, false)
  from public.company_team(company) t
  left join public.company_members m on m.company_id = company and m.user_id = t.user_id
  left join public.invites i on t.pending and i.company_id = company and i.email = t.email and i.used_at is null
  where auth.jwt() ->> 'client_id' is null
  order by t.pending, t.since;
$$;

create function public.invite_with_workspace(company uuid, invite_email text, invite_role text, enabled boolean)
returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare expires timestamptz;
begin
  if auth.jwt() ->> 'client_id' is not null then raise exception 'Sign in to BuildTrack to manage access'; end if;
  expires := public.invite_member(company, invite_email, invite_role);
  update public.invites set workspace_enabled = enabled
    where company_id = company and email = lower(trim(invite_email)) and used_at is null;
  return expires;
end;
$$;

create function public.set_workspace_access(company uuid, member uuid, enabled boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.jwt() ->> 'client_id' is not null then raise exception 'Sign in to BuildTrack to manage access'; end if;
  update public.company_members target set workspace_enabled = enabled
    from public.company_members actor
    where target.company_id = company and target.user_id = member
      and actor.company_id = company and actor.user_id = auth.uid()
      and (actor.role = 'owner' or (actor.role = 'admin' and target.role <> 'owner' and target.user_id <> actor.user_id));
  if not found then raise exception 'Cannot change workspace access for this member'; end if;
end;
$$;

revoke all on function public.workspace_access(), public.workspace_team(uuid),
  public.invite_with_workspace(uuid,text,text,boolean), public.set_workspace_access(uuid,uuid,boolean)
  from public, anon, authenticated;
grant execute on function public.workspace_access(), public.workspace_team(uuid),
  public.invite_with_workspace(uuid,text,text,boolean), public.set_workspace_access(uuid,uuid,boolean)
  to authenticated;

create or replace function public.hook_custom_access_token(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if event ->> 'authentication_method' = 'password' and not exists (
    select 1 from auth.users u
    where u.id = (event ->> 'user_id')::uuid and u.email_confirmed_at is not null
      and (exists (select 1 from public.company_members m where m.user_id = u.id)
        or exists (select 1 from public.invites i where i.email = lower(u.email)
                   and i.used_at is null and i.expires_at > now()))
  ) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'Check your invitation or contact your admin.'));
  end if;
  return jsonb_build_object('claims', event -> 'claims');
end;
$$;
