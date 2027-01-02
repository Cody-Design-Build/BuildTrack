-- Legacy collections continue to use text cells. Keep the same row RPCs and
-- revision checks for old clients as well as typed forms.
alter table permissions.collections add column definitions jsonb;
create function permissions.collection_fields(c permissions.collections) returns jsonb
language sql immutable set search_path='' as $$
  select coalesce(c.definitions,(select jsonb_agg(jsonb_build_object('name',f,'type','text') order by i)
    from unnest(c.fields) with ordinality a(f,i)))
$$;

-- Foreign keys prevent concurrent edits from leaving dangling references.
-- The link index contains no display names or copies of linked records.
create table permissions.collection_links (
  company_id uuid, source uuid, item uuid, field integer,
  kind text, record_id text, target uuid, row_id uuid,
  primary key(company_id,source,item,field),
  foreign key(company_id,source,item) references permissions.collection_rows on delete cascade,
  foreign key(company_id,kind,record_id) references public.records,
  foreign key(company_id,target,row_id) references permissions.collection_rows
);
create index collection_link_records on permissions.collection_links(company_id,kind,record_id);
create index collection_link_rows on permissions.collection_links(company_id,target,row_id);
revoke all on permissions.collection_links from public,anon,authenticated,service_role;

create function public.define_collection(company uuid,name text,definitions jsonb,collection uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  spec jsonb;
  kind text;
  labels text[] := '{}';
  existing permissions.collections;
  target_id uuid;
  extra integer;
begin
  if auth.jwt()->>'client_id' is not null or not exists(
    select from public.company_members m where m.company_id=company and m.user_id=auth.uid() and m.role='owner'
  ) then raise exception 'Company owner required' using errcode='42501'; end if;
  if jsonb_typeof(definitions) is distinct from 'array' or jsonb_array_length(definitions) not between 1 and 12
    then raise exception 'Choose 1 to 12 fields'; end if;
  for spec in select jsonb_array_elements(definitions) loop
    kind := spec->>'type';
    if jsonb_typeof(spec->'name') is distinct from 'string' or length(spec->>'name') not between 1 and 60
      or spec->>'name' <> btrim(spec->>'name') or spec->>'name' ~ '[[:cntrl:]]'
      or kind is null or kind not in ('text','date','number','currency','select','job','employee','collection')
      or (spec - 'name' - 'type' - case kind when 'select' then 'options' when 'collection' then 'target' else 'name' end) <> '{}'
    then raise exception 'Invalid field definition'; end if;
    if kind='select' and (jsonb_typeof(spec->'options') is distinct from 'array'
      or jsonb_array_length(spec->'options') not between 2 and 40
      or exists(select from jsonb_array_elements(spec->'options') v where jsonb_typeof(v)<>'string')
      or exists(select from jsonb_array_elements_text(spec->'options') v
        where length(v) not between 1 and 80 or v<>btrim(v) or v ~ '[[:cntrl:]]')
      or (select count(distinct lower(v)) from jsonb_array_elements_text(spec->'options') v)<>jsonb_array_length(spec->'options'))
    then raise exception 'Provide 2 to 40 distinct choices'; end if;
    if kind='collection' and not exists(select from permissions.collections t
      where t.company_id=company and t.id::text=spec->>'target' and permissions.collection_allowed(company,t.id,'read'))
    then raise exception 'Linked collection unavailable'; end if;
    labels:=array_append(labels,spec->>'name');
  end loop;
  if (select count(distinct lower(f)) from unnest(labels) f)<>cardinality(labels)
    then raise exception 'Provide distinct field labels'; end if;
  if collection is null then
    target_id:=public.create_collection(company,name,labels);
  else
    select * into existing from permissions.collections c where c.company_id=company and c.id=collection for update;
    extra:=cardinality(labels)-cardinality(existing.fields);
    if not found or name is distinct from existing.name or extra<=0
      or exists(select from jsonb_array_elements(permissions.collection_fields(existing)) with ordinality a(f,i)
        where f is distinct from definitions->(i::int-1))
    then raise exception 'Collection changed or invalid. Only append new fields.'; end if;
    target_id:=collection;
    update permissions.collection_rows set cells=cells||array_fill(''::text,array[extra]),revision=revision+1
      where company_id=company and collection_id=target_id;
  end if;
  update permissions.collections c set definitions=define_collection.definitions, fields=labels
    where c.company_id=company and c.id=target_id;
  return target_id;
end $$;
revoke all on function public.define_collection(uuid,text,jsonb,uuid) from public,anon,service_role;
grant execute on function public.define_collection(uuid,text,jsonb,uuid) to authenticated;

create or replace function public.custom_collections(company uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('owner',auth.jwt()->>'client_id' is null and exists(
      select from public.company_members m where m.company_id=company and m.user_id=auth.uid() and m.role='owner'),
    'collections',coalesce(jsonb_agg(jsonb_build_object(
      'id',c.id,'name',c.name,'fields',c.fields,
      'definitions',(select jsonb_agg(case when f->>'type'='collection'
          and not permissions.collection_allowed(company,(f->>'target')::uuid,'read') then f-'target' else f end order by i)
        from jsonb_array_elements(permissions.collection_fields(c)) with ordinality a(f,i)),
      'create',permissions.collection_allowed(company,c.id,'create'),
      'update',permissions.collection_allowed(company,c.id,'update'),
      'delete',permissions.collection_allowed(company,c.id,'delete')
    ) order by c.name),'[]'))
  from permissions.collections c where c.company_id=company and permissions.collection_allowed(company,c.id,'read')
$$;

-- Job references require job visibility, not access to the job's financial fields.
create function permissions.link_visible(company uuid,spec jsonb,v text) returns boolean
language sql stable set search_path='' as $$
  select case spec->>'type'
    when 'collection' then permissions.collection_allowed(company,(spec->>'target')::uuid,'read')
      and exists(select from permissions.collection_rows r where r.company_id=company
        and r.collection_id=(spec->>'target')::uuid and r.id::text=v)
    when 'job' then exists(select from public.records r where r.company_id=company and r.collection='jobs' and r.id=v
      and coalesce(r.data->>'privateFor','')='' and (not public.record_access_mode(company)
        or permissions.job_action(company,'jobs','read',v)))
    when 'employee' then exists(select from public.records r where r.company_id=company and r.collection='team' and r.id=v
      and coalesce(r.data->>'privateFor','')='' and public.can_read_record(company,'team',v,r.data))
    else true end
$$;
revoke all on function permissions.collection_fields(permissions.collections),permissions.link_visible(uuid,jsonb,text)
  from public,anon,authenticated,service_role;

create or replace function public.collection_rows(company uuid,collection uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare specs jsonb;
begin
  select permissions.collection_fields(c) into specs from permissions.collections c where c.company_id=company and c.id=collection;
  if not found or not permissions.collection_allowed(company,collection,'read')
    then raise exception 'Collection unavailable' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'revision',r.revision,'values',masked.cells)
        || case when masked.hidden is null then '{}'::jsonb else jsonb_build_object('restricted',masked.hidden) end
        order by r.id),'[]')
    from permissions.collection_rows r cross join lateral (
      select array_agg(case when visible then v else '' end order by i) cells,
        array_agg(i-1 order by i) filter(where not visible) hidden
      from (select v,i,v='' or permissions.link_visible(company,specs->(i::int-1),v) visible
        from unnest(r.cells) with ordinality a(v,i) offset 0) visibility
    ) masked where r.company_id=company and r.collection_id=collection);
end $$;

create or replace function public.write_collection_row(company uuid,collection uuid,item uuid,expected integer,values_list text[])
returns uuid language plpgsql security definer set search_path='' as $$
declare
  operation text := case when item is null then 'create' when values_list is null then 'delete' else 'update' end;
  specs jsonb;
  prior text[];
  spec jsonb;
  kind text;
  v text;
  result uuid;
begin
  if not permissions.collection_allowed(company,collection,operation) then
    raise exception 'Collection operation denied' using errcode='42501';
  end if;
  -- Block schema changes during a row write. An append increments every
  -- revision, so stale edits cannot overwrite newly added fields.
  select permissions.collection_fields(c) into specs from permissions.collections c
    where c.company_id=company and c.id=collection for share;
  if not found or (item is null)<>(expected is null) or (operation<>'delete' and (
    array_ndims(values_list) is distinct from 1 or array_lower(values_list,1)<>1
    or cardinality(values_list)<>jsonb_array_length(specs)
    or exists(select from unnest(values_list) cell where cell is null or length(cell)>2000)
  )) then raise exception 'Invalid collection row'; end if;
  if item is not null then
    select array(select unnest(r.cells)) into prior from permissions.collection_rows r
      where r.company_id=company and r.collection_id=collection and r.id=item and r.revision=expected for update;
    if not found then raise exception 'Row changed or removed. Reload and review.'; end if;
  end if;
  if operation='delete' then
    delete from permissions.collection_rows r where r.company_id=company and r.collection_id=collection and r.id=item;
    return item;
  end if;

  for i in 1..jsonb_array_length(specs) loop
    spec:=specs->(i-1);
    kind:=spec->>'type';
    v:=values_list[i];
    if prior[i]<>'' and not permissions.link_visible(company,spec,prior[i]) then
      if v<>'' then raise exception 'Linked record unavailable'; end if;
      values_list[i]:=prior[i];
      continue;
    end if;
    if v='' then continue; end if;
    if (kind='number' and v!~'^-?[0-9]+([.][0-9]+)?$')
      or (kind='currency' and v!~'^-?[0-9]+([.][0-9]{1,2})?$')
      or (kind='date' and v!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
      or (kind='select' and not ((spec->'options') ? v))
    then raise exception 'Invalid value for %',spec->>'name'; end if;
    if kind='date' then perform v::date; end if;
    if not permissions.link_visible(company,spec,v) then raise exception 'Linked record unavailable'; end if;
  end loop;
  if operation='create' then
    insert into permissions.collection_rows(company_id,collection_id,cells)
      values(company,collection,values_list) returning id into result;
  else
    update permissions.collection_rows r set cells=values_list,revision=r.revision+1
      where r.company_id=company and r.collection_id=collection and r.id=item returning r.id into result;
    delete from permissions.collection_links l where l.company_id=company and l.source=collection and l.item=write_collection_row.item;
  end if;
  insert into permissions.collection_links(company_id,source,item,field,kind,record_id,target,row_id)
    select company,collection,result,i,
      case f->>'type' when 'job' then 'jobs' when 'employee' then 'team' end,
      case when f->>'type'<>'collection' then values_list[i] end,
      (f->>'target')::uuid,
      case when f->>'type'='collection' then values_list[i]::uuid end
    from jsonb_array_elements(specs) with ordinality a(f,i)
    where f->>'type' in ('job','employee','collection') and values_list[i]<>'';
  return result;
exception when foreign_key_violation then raise exception 'Record linked or unavailable. Review references first.';
end $$;

-- Shared definitions carry only a source reference and supported controls.
create or replace function permissions.check_surface_sources() returns trigger
language plpgsql security definer set search_path='' as $$
declare v jsonb;
begin
  for v in select jsonb_path_query(new.definition,'strict $.** ? (@.source == "custom")', '{}', true) loop
    if (v - array['source','collection','title'] <> '{}'::jsonb
        and not (v - array['source','collection','title','kind','measure','groupBy','actions'] = '{}'::jsonb
          and coalesce(v->>'measure','')='count'
          and ((coalesce(v->>'kind','') in ('metric','table') and not v ? 'groupBy')
            or (coalesce(v->>'kind','')='bar' and coalesce(v->>'groupBy','')='job'))
          and (not v ? 'actions' or v->'actions' in ('["create"]','["edit"]','["create","edit"]','["edit","create"]'))))
      or jsonb_typeof(v->'title') is distinct from 'string' or length(btrim(v->>'title')) not between 1 and 80
      or not exists(select from permissions.collections c where c.company_id=new.company_id
        and c.id::text=v->>'collection' and permissions.collection_allowed(c.company_id,c.id,'read')
        and (not v ? 'groupBy' or c.definitions @> '[{"type":"job"}]'))
      or (public.record_access_mode(new.company_id)
        and public.business_access(new.company_id,'surface.views','publish')->>'allowed' is distinct from 'true')
    then raise exception 'Custom collection publication denied' using errcode='42501'; end if;
  end loop;
  return new;
end $$;

-- Delegated access may be narrower than the human viewer's access. Exclude
-- entire rows with unavailable targets, including before search and pagination.
create function permissions.agent_links_visible(company uuid,specs jsonb,cells text[]) returns boolean
language sql stable set search_path='' as $$
  select not exists (
    select from jsonb_array_elements(specs) with ordinality a(f,i)
    where f->>'type' in ('job','employee','collection') and cells[i]<>''
      and (not permissions.link_visible(company,f,cells[i])
        or permissions.agent_job_mode(company,
          case f->>'type' when 'job' then 'jobs' when 'employee' then 'team' else 'custom.'||(f->>'target') end,
          'read',case when f->>'type'='job' then cells[i] end)='disabled'))
$$;
revoke all on function permissions.agent_links_visible(uuid,jsonb,text[]) from public,anon,authenticated,service_role;

-- Preserve the existing supervisor boundary and operation-specific checks.
alter function permissions.agent_operations(uuid,text,jsonb,boolean) rename to base_agent_operations;
create function permissions.agent_operations(company uuid, tool text, args jsonb, reviewed boolean)
returns jsonb language plpgsql set search_path='' as $$
declare
  op text:=case when tool='review_target' then args->>'operation' else tool end;
  target uuid;
  specs jsonb;
  existing text[];
begin
  if tool='list_collections' then
    -- Enrich only the catalog already approved by the existing operation.
    -- Do not disclose the id of a target absent from that delegated catalog.
    specs:=permissions.base_agent_operations(company,tool,args,reviewed);
    return (select coalesce(jsonb_agg(entry || jsonb_build_object('definitions',
      (select jsonb_agg(case when f->>'type'='collection' and not exists(
          select from jsonb_array_elements(specs) t where t->>'id'=f->>'target')
        then f-'target' else f end order by i)
        from jsonb_array_elements(permissions.collection_fields(c)) with ordinality a(f,i))
      ) order by c.name),'[]')
      from jsonb_array_elements(specs) entry join permissions.collections c
        on c.company_id=company and c.id::text=entry->>'id');
  end if;
  if tool='list_rows' or op in ('create_row','update_row','delete_row') then
    target:=(args->>'collection')::uuid;
    if target is null or jsonb_typeof(args) is distinct from 'object'
      or not exists(select from public.restricted_workspace_access() w where w.company_id=company and w.chat)
      or (tool<>'review_target' and reviewed is not true)
      or permissions.agent_job_mode(company,'custom.'||target::text,'read',null)='disabled'
      or not permissions.collection_allowed(company,target,'read')
    then raise exception 'Collection denied' using errcode='42501'; end if;
    select permissions.collection_fields(c) into specs from permissions.collections c
      where c.company_id=company and c.id=target for share;
    if not found then raise exception 'Collection denied'; end if;
    if tool='list_rows' then
      return (select coalesce(jsonb_agg(to_jsonb(q) order by q.id),'[]') from (
        select r.id,r.revision,r.cells from permissions.collection_rows r where r.company_id=company and r.collection_id=target
          and r.id::text>coalesce(args->>'after','')
          and permissions.agent_links_visible(company,specs,r.cells)
          and strpos(lower(array_to_string(r.cells,' ')),lower(coalesce(args->>'search','')))>0
        order by r.id limit 10) q);
    end if;
    -- A create preview with an unexpected id must not return another row's cells.
    if op='create_row' and args?'id' then raise exception 'Collection denied'; end if;
    if op in ('update_row','delete_row') then
      select r.cells into existing from permissions.collection_rows r
        where r.company_id=company and r.collection_id=target and r.id=(args->>'id')::uuid for update;
      if not found or not permissions.agent_links_visible(company,specs,existing) then raise exception 'Collection denied'; end if;
    end if;
    if args?'cells' and not permissions.agent_links_visible(company,specs,
      array(select jsonb_array_elements_text(args->'cells'))) then raise exception 'Linked record denied'; end if;
  end if;
  return permissions.base_agent_operations(company,tool,args,reviewed);
end $$;
revoke all on function permissions.agent_operations(uuid,text,jsonb,boolean) from public,anon,authenticated,service_role;
