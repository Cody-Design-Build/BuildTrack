-- Custom data stays out of public.records, the sample database and full snapshot
-- loaders. No dynamic SQL or user-defined table or column identifiers.
create table permissions.collections (
  company_id uuid references public.companies on delete cascade,
  id uuid default gen_random_uuid() unique,
  name text not null,
  fields text[] not null,
  primary key(company_id,id)
);
create unique index collection_names on permissions.collections(company_id,lower(name));

create table permissions.collection_rows (
  company_id uuid,
  collection_id uuid,
  id uuid default gen_random_uuid(),
  revision integer not null default 1,
  cells text[] not null,
  primary key(company_id,collection_id,id),
  foreign key(company_id,collection_id) references permissions.collections on delete cascade
);
revoke all on permissions.collections,permissions.collection_rows from public,anon,authenticated,service_role;

create function permissions.collection_allowed(company uuid, target uuid, operation text)
returns boolean language sql stable set search_path='' as $$
  select auth.jwt()->>'client_id' is null and exists(
    select from public.company_members m where m.company_id=company and m.user_id=auth.uid()
      and (m.role='owner' or (
        exists(select from permissions.enforcement e where e.company_id=company)
        and public.business_access(company,'custom.'||target::text,'read')->>'allowed'='true'
        and public.business_access(company,'custom.'||target::text,operation)->>'allowed'='true'
      )))
$$;
revoke all on function permissions.collection_allowed(uuid,uuid,text) from public,anon,authenticated,service_role;

create function public.create_collection(company uuid,name text,fields text[]) returns uuid
language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
  if auth.jwt()->>'client_id' is not null or not exists(
    select from public.company_members m where m.company_id=company and m.user_id=auth.uid() and m.role='owner'
  ) then raise exception 'Company owner required' using errcode='42501'; end if;
  if name is null or length(btrim(name)) not between 1 and 80 or name ~ '[[:cntrl:]]'
    or fields is null or array_ndims(fields) is distinct from 1 or cardinality(fields) not between 1 and 12
    or exists(select from unnest(fields) f where f is null or length(btrim(f)) not between 1 and 60 or f ~ '[[:cntrl:]]')
    or (select count(distinct lower(btrim(f))) from unnest(fields) f)<>cardinality(fields)
  then raise exception 'Provide a name and 1 to 12 distinct field labels'; end if;
  insert into permissions.collections(company_id,name,fields)
    values(company,btrim(name),array(select btrim(f) from unnest(fields) f)) returning id into target;
  insert into permissions.actions(resource,action)
    select 'custom.'||target::text,unnest(array['read','create','update','delete']);
  return target;
end $$;

create function public.custom_collections(company uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('owner',auth.jwt()->>'client_id' is null and exists(
      select from public.company_members m where m.company_id=company and m.user_id=auth.uid() and m.role='owner'),
    'collections',coalesce(jsonb_agg(jsonb_build_object(
      'id',c.id,'name',c.name,'fields',c.fields,
      'create',permissions.collection_allowed(company,c.id,'create'),
      'update',permissions.collection_allowed(company,c.id,'update'),
      'delete',permissions.collection_allowed(company,c.id,'delete')
    ) order by c.name),'[]'))
  from permissions.collections c where c.company_id=company and permissions.collection_allowed(company,c.id,'read')
$$;

create function public.collection_rows(company uuid,collection uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not permissions.collection_allowed(company,collection,'read')
    or not exists(select from permissions.collections c where c.company_id=company and c.id=collection)
    then raise exception 'Collection unavailable' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'revision',r.revision,'values',r.cells)
      order by r.id),'[]') from permissions.collection_rows r
    where r.company_id=company and r.collection_id=collection);
end $$;

create function public.write_collection_row(company uuid,collection uuid,item uuid,expected integer,values_list text[])
returns uuid language plpgsql security definer set search_path='' as $$
declare
  operation text := case when item is null then 'create' when values_list is null then 'delete' else 'update' end;
  width integer;
  result uuid;
begin
  if not permissions.collection_allowed(company,collection,operation) then
    raise exception 'Collection operation denied' using errcode='42501';
  end if;
  select cardinality(c.fields) into width from permissions.collections c where c.company_id=company and c.id=collection;
  if width is null or (item is null)<>(expected is null) or (operation<>'delete' and (
    array_ndims(values_list) is distinct from 1 or cardinality(values_list)<>width
    or exists(select from unnest(values_list) v where v is null or length(v)>2000)
  )) then raise exception 'Invalid collection row'; end if;
  if operation='create' then
    insert into permissions.collection_rows(company_id,collection_id,cells)
      values(company,collection,values_list) returning id into result;
  elsif operation='update' then
    update permissions.collection_rows set cells=values_list,revision=revision+1
      where company_id=company and collection_id=collection and id=item and revision=expected returning id into result;
  else
    delete from permissions.collection_rows where company_id=company and collection_id=collection
      and id=item and revision=expected returning id into result;
  end if;
  if result is null then raise exception 'Row changed or removed. Reload and review.'; end if;
  return result;
end $$;
revoke all on function public.create_collection(uuid,text,text[]),public.custom_collections(uuid),
  public.collection_rows(uuid,uuid),public.write_collection_row(uuid,uuid,uuid,integer,text[])
  from public,anon,service_role;
grant execute on function public.create_collection(uuid,text,text[]),public.custom_collections(uuid),
  public.collection_rows(uuid,uuid),public.write_collection_row(uuid,uuid,uuid,integer,text[]) to authenticated;

-- Shared pages keep references, never result rows or saved custom search terms.
create function permissions.check_surface_sources() returns trigger
language plpgsql security definer set search_path='' as $$
declare v jsonb;
begin
  for v in select jsonb_path_query(new.definition,'strict $.** ? (@.source == "custom")', '{}', true) loop
    if v - array['source','collection','title'] <> '{}'::jsonb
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
create trigger check_surface_sources before insert or update of definition on surface_private.publications
  for each row execute function permissions.check_surface_sources();
