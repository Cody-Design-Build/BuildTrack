-- Each space is permanently bound to one pilot or to the shared workspace.
-- Turning on the team library must never publish an earlier pilot's files.
create table files_private.spaces (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies on delete cascade,
  pilot_user uuid,
  unique nulls not distinct (company_id,pilot_user)
);
create table files_private.nodes (
  id uuid primary key default gen_random_uuid(),
  space uuid not null references files_private.spaces,
  parent uuid,
  name text not null check (length(name) between 1 and 160 and name not in ('.','..')
    and name !~ '[[:cntrl:]/]' and strpos(name,chr(92))=0),
  kind text not null check (kind in ('folder','file')),
  bytes bigint,
  state text not null check (state in ('pending','ready','trash')),
  creator uuid not null,
  changed timestamptz not null default now(),
  revision int not null default 1,
  unique(space,id),
  foreign key (space,parent) references files_private.nodes(space,id)
);
create unique index native_names on files_private.nodes(space,parent,lower(name))
  nulls not distinct where state='ready';
revoke all on files_private.spaces, files_private.nodes from public,anon,authenticated,service_role;

create function files_private.current_space(company uuid) returns uuid
language sql stable security definer set search_path='' as $$
  select s.id from files_private.spaces s where s.company_id=company and
    case public.files_access(company)
      when 'pilot' then s.pilot_user=auth.uid()
      when 'team' then s.pilot_user is null
      else false end
$$;
revoke all on function files_private.current_space(uuid) from public,anon,authenticated,service_role;

-- Use immutable object keys. Only the reserving user may upload a pending file.
insert into storage.buckets(id,name,public,file_size_limit)
values ('native-files','native-files',false,26214400);
create function public.native_object_allowed(object_name text, writing boolean) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select from files_private.nodes n
    where n.space=files_private.current_space(public.company_of_path(object_name))
      and n.id=public.company_of_path(split_part(object_name,'/',2))
      and object_name=split_part(object_name,'/',1)||'/'||n.id::text and n.kind='file'
      and case when writing then n.state='pending' and n.creator=auth.uid()
        and n.changed>now()-interval '1 hour'
        else n.state='ready' or (n.state='pending' and n.creator=auth.uid()) end
  )
$$;
revoke all on function public.native_object_allowed(text,boolean) from public,anon,service_role;
grant execute on function public.native_object_allowed(text,boolean) to authenticated;
create policy "Read native files" on storage.objects for select to authenticated
  using(bucket_id='native-files' and public.native_object_allowed(name,false));
create policy "Upload reserved native files" on storage.objects for insert to authenticated
  with check(bucket_id='native-files' and public.native_object_allowed(name,true));

create function public.native_files(company uuid, command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  sid uuid := files_private.current_space(company);
  op text := command->>'op';
  node files_private.nodes;
  destination uuid := (command->>'parent')::uuid;
  label text := trim(command->>'name');
  actual bigint;
begin
  if command->>'scope' is distinct from public.files_access(company) then
    raise exception 'Storage access changed. Reload Files.' using errcode='42501';
  end if;
  if op='status' then return to_jsonb(sid is not null); end if;
  if sid is null then raise exception 'Files unavailable' using errcode='42501'; end if;
  if op='list' then
    return (select coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'parent',parent,'kind',kind,'name',name,'bytes',bytes,'changed',changed,
      'revision',revision,'trash',state='trash') order by lower(name),id),'[]'::jsonb)
      from files_private.nodes where space=sid and state<>'pending');
  end if;

  -- Serialize tree edits, including concurrent moves and trashing a parent.
  perform 1 from files_private.spaces where id=sid for update;
  if op='cancel' then
    delete from files_private.nodes n where n.space=sid and n.id=(command->>'id')::uuid
      and n.state='pending' and n.creator=auth.uid() and not exists (
        select from storage.objects where bucket_id='native-files' and name=company::text||'/'||n.id::text);
    return 'true'::jsonb;
  end if;
  if op in ('rename','move','trash','restore','finish') then
    select * into node from files_private.nodes where space=sid and id=(command->>'id')::uuid;
    if not found or node.revision is distinct from (command->>'revision')::int
      or node.state<>(case op when 'restore' then 'trash' when 'finish' then 'pending' else 'ready' end)
      then raise exception 'Item changed. Refresh and try again.'; end if;
    if op<>'move' then destination:=node.parent; end if;
    if op<>'rename' then label:=node.name; end if;
  elsif op is null or op not in ('folder','reserve') then
    raise exception 'Invalid file operation';
  end if;
  if destination is not null and not exists(select from files_private.nodes
    where space=sid and id=destination and kind='folder' and state='ready') then
    raise exception 'Destination unavailable';
  end if;
  if coalesce(label,'')='' then raise exception 'Name required'; end if;
  if op in ('reserve','folder','finish','restore','rename','move') and exists(
    select from files_private.nodes where space=sid and (state='ready' or
      (state='pending' and changed>now()-interval '1 hour')) and parent is not distinct from destination
      and lower(name)=lower(label) and id is distinct from node.id) then
    raise exception 'Name already in use';
  end if;
  if op in ('folder','reserve') then
    insert into files_private.nodes(space,parent,name,kind,state,creator)
    values(sid,destination,label,case when op='folder' then 'folder' else 'file' end,
      case when op='folder' then 'ready' else 'pending' end,auth.uid()) returning * into node;
  else
    if op='move' and exists (
      with recursive ancestors as (
        select id,parent from files_private.nodes where space=sid and id=destination
        union select n.id,n.parent from files_private.nodes n join ancestors a on n.id=a.parent
      ) select from ancestors where id=node.id
    ) then raise exception 'Cannot move a folder inside itself'; end if;
    if op='trash' and exists(select from files_private.nodes where space=sid and parent=node.id
      and (state='ready' or (state='pending' and changed>now()-interval '1 hour')))
      then raise exception 'Empty the folder first'; end if;
    if op='finish' then
      if node.creator<>auth.uid() then raise exception 'Upload owner required'; end if;
      select (metadata->>'size')::bigint into actual from storage.objects
        where bucket_id='native-files' and name=company::text||'/'||node.id::text;
      if actual is null or actual not between 1 and 26214400 then raise exception 'Upload incomplete'; end if;
    end if;
    update files_private.nodes set name=label,parent=destination,revision=revision+1,
      bytes=coalesce(actual,bytes),changed=now(),state=case when op='trash' then 'trash' else 'ready' end
      where id=node.id returning * into node;
  end if;
  return jsonb_build_object('id',node.id,'revision',node.revision);
end $$;
revoke all on function public.native_files(uuid,jsonb) from public,anon,service_role;
grant execute on function public.native_files(uuid,jsonb) to authenticated;
