-- Documents owns the company file index. No credentials or file contents.
create schema files_private;
revoke all on schema files_private from public, anon, authenticated, service_role;

-- Operator opt-in. A missing row, including after a membership is removed, denies access.
create table files_private.rollout (
  company_id uuid primary key references public.companies on delete cascade,
  pilot_user uuid,
  foreign key (company_id,pilot_user) references public.company_members(company_id,user_id) on delete cascade
);
create function public.files_access(company uuid)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((select case when r.pilot_user is null then 'team' else 'pilot' end
    from files_private.rollout r join public.workspace_access() a on a.company_id=r.company_id
    where r.company_id=company and (r.pilot_user is null or r.pilot_user=a.user_id)), 'off')
$$;
revoke all on function public.files_access(uuid) from public,anon,service_role;
grant execute on function public.files_access(uuid) to authenticated;

create table files_private.sources (
  company_id uuid primary key references public.companies on delete cascade,
  binding text not null, checkpoint text, generation bigint not null default 0,
  allow_rename boolean not null default false, ready boolean not null default false, checked_at timestamptz
);
create table files_private.items (
  company_id uuid references files_private.sources on delete cascade,
  file_id text, path_key text, metadata jsonb,
  tags text[] not null default '{}', links text[] not null default '{}',
  version bigint not null default 1,
  primary key(company_id,file_id)
);
create index company_file_paths on files_private.items(company_id,path_key text_pattern_ops);
create table files_private.edits (
  company_id uuid references files_private.sources on delete cascade,
  file_id text, actor uuid not null, at timestamptz not null default now(),
  tags text[], links text[], version bigint
);
create table files_private.renames (
  request_id uuid primary key default gen_random_uuid(),
  company_id uuid references files_private.sources on delete cascade,
  file_id text not null, actor uuid not null, requested_at timestamptz not null default now(),
  binding text not null, old_path text not null, revision text not null, new_name text not null,
  status text not null default 'queued' check(status in ('queued','completed','blocked'))
);
create unique index one_pending_rename on files_private.renames(company_id,file_id) where status='queued';
create index file_rename_history on files_private.renames(company_id,file_id,requested_at desc);
revoke all on all tables in schema files_private from public, anon, authenticated, service_role;

-- One transaction per ordered provider page. Reject a worker racing a newer pass.
create function public.sync_company_files(company uuid, command jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  src files_private.sources;
  item jsonb;
  k text;
begin
  insert into files_private.sources(company_id,binding) values(company,'') on conflict do nothing;
  select * into strict src from files_private.sources where company_id=company for update;
  if command->>'op'='checkpoint' then
    return jsonb_build_object('generation',src.generation,'binding',src.binding,'cursor',src.checkpoint);
  end if;
  if (command->>'generation')::bigint is distinct from src.generation then raise exception 'Stale index pass'; end if;
  if command->>'op'='disable' then
    update files_private.renames set status='blocked' where company_id=company and status='queued';
    update files_private.sources set ready=false, checkpoint=null, generation=generation+1 where company_id=company;
    return '{}'::jsonb;
  end if;
  if command->>'op'='renames' and src.ready and src.allow_rename and src.binding=command->>'binding' then
    update files_private.renames r set status='blocked'
      where r.company_id=company and r.status='queued' and
      (r.binding<>src.binding or r.requested_at<now()-interval '1 day' or not exists(
        select from public.company_members m where m.company_id=company and m.user_id=r.actor
          and m.workspace_enabled and m.role in ('owner','admin')));
    return (select coalesce(jsonb_agg(row_to_json(batch)),'[]') from (
      select request_id,file_id,old_path,revision,new_name from files_private.renames
        where company_id=company and status='queued' order by requested_at limit 20
    ) batch);
  end if;
  if command->>'op'='finish' and src.ready and src.allow_rename and src.binding=command->>'binding' then
    update files_private.renames set status=case when command->>'ok'='true' then 'completed' else 'blocked' end
      where request_id=(command->>'request_id')::uuid and company_id=company and status='queued';
    return '{}'::jsonb;
  end if;
  if command->>'op' is distinct from 'page' or coalesce(command->>'cursor','')='' or
     jsonb_typeof(command->'items') is distinct from 'array' then raise exception 'Invalid index page'; end if;
  if src.binding<>command->>'binding' then
    update files_private.renames set status='blocked' where company_id=company and status='queued';
  end if;
  if (command->>'reset')::boolean then
    update files_private.items set metadata=null,path_key=null,version=version+1
      where company_id=company and metadata is not null;
  elsif src.binding is distinct from command->>'binding' or src.checkpoint is null then
    raise exception 'Full scan required';
  end if;
  for item in select value from jsonb_array_elements(command->'items') loop
    k := item->>'key';
    if k is null or left(k,1)<>'/' then raise exception 'Invalid path'; end if;
    if item->>'type'='deleted' then
      update files_private.items set metadata=null,path_key=null,version=version+1
        where company_id=company and (path_key=k or starts_with(path_key,k||'/'));
    elsif item->>'type'='file' then
      -- A new file at the old path must not inherit the old file's annotations.
      update files_private.items set metadata=null,path_key=null,version=version+1
        where company_id=company and path_key=k and file_id<>item->>'id';
      insert into files_private.items as existing(company_id,file_id,path_key,metadata)
        values(company,item->>'id',k,item-'key'-'type')
        on conflict (company_id,file_id) do update set
          path_key=excluded.path_key,metadata=excluded.metadata,version=existing.version+1
          where existing.metadata is distinct from excluded.metadata or existing.path_key is distinct from excluded.path_key;
    else raise exception 'Unknown entry'; end if;
  end loop;
  update files_private.sources set binding=command->>'binding', checkpoint=command->>'cursor',
    allow_rename=coalesce((command->>'allowRename')::boolean,false),generation=generation+1, ready=(command->>'complete')::boolean, checked_at=now()
    where company_id=company;
  return jsonb_build_object('generation',src.generation+1);
end $$;
revoke all on function public.sync_company_files(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.sync_company_files(uuid,jsonb) to service_role;

create function public.company_files(company uuid, command jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  src files_private.sources;
  result jsonb;
  can_rename boolean;
  requested text;
  row_data files_private.items;
  new_tags text[];
  new_links text[];
  q text := lower(trim(coalesce(command->>'query','')));
  job text := nullif(command->>'job','');
begin
  if public.files_access(company)='off' or
     (public.files_access(company)='pilot' and command->>'op' is distinct from 'search') then
    raise exception 'Workspace access required' using errcode='42501';
  end if;
  select * into src from files_private.sources where company_id=company for share;
  if not found or not src.ready or src.checked_at < now()-interval '30 minutes' then
    if command->>'op'='search' then return '{"ready":false,"files":[]}'::jsonb; end if;
    raise exception 'Index unavailable';
  end if;
  can_rename:=public.files_access(company)='team' and src.allow_rename and exists(select from public.company_members m
    where m.company_id=company and m.user_id=auth.uid() and m.role in ('owner','admin'));
  if command->>'op' in ('edit','rename') then
    select * into row_data from files_private.items where company_id=company
      and file_id=command->>'id' and metadata is not null for update;
    if not found or row_data.version is distinct from (command->>'version')::bigint then
      raise exception 'File changed. Refresh before saving.';
    end if;
    if command->>'op'='rename' then
      requested:=trim(command->>'name');
      if not can_rename or requested is null or length(requested) not between 1 and 180 or
        requested ~ '[[:cntrl:]/:*?"<>|]' or strpos(requested,chr(92))>0 or left(requested,1)='.' or right(requested,1)='.' or
        lower(requested)=lower(regexp_replace(row_data.metadata->>'path','^.*/','')) or
        lower(substring(requested from '[.][^./]+$')) is distinct from lower(substring(row_data.metadata->>'path' from '[.][^./]+$')) then
        raise exception 'Rename unavailable or invalid name';
      end if;
      insert into files_private.renames(company_id,file_id,actor,binding,old_path,revision,new_name)
        values(company,row_data.file_id,auth.uid(),src.binding,row_data.metadata->>'path',row_data.metadata->>'rev',requested);
      update files_private.items set version=version+1 where company_id=company and file_id=row_data.file_id;
      return jsonb_build_object('status','queued','name',requested);
    end if;
    if jsonb_typeof(command->'tags') is distinct from 'array' or jsonb_typeof(command->'links') is distinct from 'array'
       or jsonb_array_length(command->'tags')>30 or jsonb_array_length(command->'links')>100 then
      raise exception 'Invalid file details';
    end if;
    new_tags:=array(select distinct lower(trim(value)) from jsonb_array_elements_text(command->'tags') order by 1);
    new_links:=array(select distinct value from jsonb_array_elements_text(command->'links') order by 1);
    if exists(select from unnest(new_tags) t where t is null or length(t) not between 1 and 48 or strpos(t,',')>0)
      or exists(select from unnest(new_links) l where l is null or length(l)>200 or
        (not l=any(row_data.links) and not exists(select from public.records r where r.company_id=company
          and r.collection=split_part(l,':',1) and r.id=substr(l,strpos(l,':')+1)
          and r.collection in ('jobs','accounts','packages','budgets','invoices','bills','bidPackages') and strpos(l,':')>1))) then
      raise exception 'Invalid tag or link';
    end if;
    update files_private.items set tags=new_tags,links=new_links,version=version+1
      where company_id=company and file_id=row_data.file_id;
    insert into files_private.edits(company_id,file_id,actor,tags,links,version)
      values(company,row_data.file_id,auth.uid(),new_tags,new_links,row_data.version+1);
    return jsonb_build_object('id',row_data.file_id,'version',row_data.version+1,'tags',new_tags,'links',new_links);
  end if;
  if command->>'op' is distinct from 'search' then raise exception 'Invalid operation'; end if;
  select coalesce(jsonb_agg(f.data order by f.file_id),'[]') into result from (
    select file_id, metadata || jsonb_build_object('tags',tags,'links',links,'version',version,
      'rename',(select jsonb_build_object('name',r.new_name,'status',r.status)
        from files_private.renames r where r.company_id=company and r.file_id=i.file_id
        order by requested_at desc limit 1)) as data
    from files_private.items i where company_id=company and metadata is not null
      and file_id>coalesce(command->>'after','')
      and (job is null or metadata->>'job'=job or ('jobs:'||job)=any(links))
      and (q='' or strpos(lower(concat_ws(' ',metadata->>'path',metadata->>'autoTags',array_to_string(tags,' '))),q)>0)
    order by file_id limit 31
  ) f;
  return jsonb_build_object('ready',true,'canRename',can_rename,'checked',src.checked_at,'files',result);
end $$;
revoke all on function public.company_files(uuid,jsonb) from public,anon,service_role;
grant execute on function public.company_files(uuid,jsonb) to authenticated;
