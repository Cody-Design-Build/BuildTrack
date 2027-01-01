-- Only shared presentation definitions live here. Personal surfaces stay in the browser.
create schema surface_private;
revoke all on schema surface_private from public, anon, authenticated, service_role;
create table surface_private.publications (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies on delete cascade,
  scope text not null check (scope in ('team','company')),
  creator uuid not null,
  revision uuid not null default gen_random_uuid(),
  definition jsonb not null,
  unique (company_id,id)
);
create table surface_private.editors (
  company_id uuid not null,
  publication uuid not null,
  member uuid not null,
  primary key (company_id,publication,member),
  foreign key (company_id,publication) references surface_private.publications(company_id,id) on delete cascade,
  foreign key (company_id,member) references public.company_members(company_id,user_id) on delete cascade
);
-- One outstanding request per viewer and publication. Only editors can read these.
create table surface_private.requests (
  company_id uuid not null,
  publication uuid not null,
  member uuid not null,
  id uuid unique not null default gen_random_uuid(),
  message text not null check (length(trim(message)) between 1 and 500),
  primary key (company_id,publication,member),
  foreign key (company_id,publication) references surface_private.publications(company_id,id) on delete cascade,
  foreign key (company_id,member) references public.company_members(company_id,user_id) on delete cascade
);
revoke all on all tables in schema surface_private from public, anon, authenticated, service_role;

create function public.surface_library(company uuid, op text, params jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  admin boolean;
  manager boolean;
  pub surface_private.publications;
  doc jsonb := params->'definition';
  result jsonb;
begin
  select m.role in ('owner','admin') into admin from public.company_members m
    where m.company_id=company and m.user_id=actor;
  if admin is null or auth.jwt()->>'client_id' is not null
    or auth.jwt()#>>'{app_metadata,surface_company}' is distinct from company::text then
    raise exception 'Surface access required';
  end if;
  if op='list' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',p.id,'scope',p.scope,'revision',p.revision,'definition',p.definition,
      'creator',case when admin or p.creator=actor then p.creator end,
      'manager',admin or (p.scope='team' and p.creator=actor),
      'editable',admin or (p.scope='team' and (p.creator=actor or actor=any(e.members))),
      'requests',case when admin or (p.scope='team' and (p.creator=actor or actor=any(e.members))) then
        coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'message',r.message))
          from surface_private.requests r where r.publication=p.id),'[]'::jsonb) else '[]'::jsonb end,
      'editors',case when admin or p.creator=actor then e.members else '{}'::uuid[] end
    ) order by p.scope,p.definition->>'name',p.id),'[]') into result
    from surface_private.publications p cross join lateral (
      select coalesce(array_agg(member),'{}'::uuid[]) members from surface_private.editors
      where company_id=company and publication=p.id
    ) e where p.company_id=company;
    return jsonb_build_object('admin',admin,'items',result);
  end if;
  if op in ('publish','replace') then
    if doc is null or jsonb_typeof(doc)<>'object' or octet_length(doc::text)>200000
      or doc - array['layout','name','pages'] <> '{}'::jsonb
      or coalesce(length(trim(doc->>'name')),0) not between 1 and 80
      or coalesce(doc->>'layout','application') not in ('application','conversation')
      or jsonb_typeof(doc->'pages') is distinct from 'array'
      or jsonb_array_length(doc->'pages') not between 1 and 20
      or exists (select from jsonb_array_elements(doc->'pages') v where
         jsonb_typeof(v)<>'object' or v - array['id','title','blocks','to','view','composition'] <> '{}'::jsonb
         or coalesce(v->>'id','') !~ '^[a-z0-9-]{1,60}$'
         or coalesce(length(trim(v->>'title')),0) not between 1 and 80
         or jsonb_typeof(v->'blocks') is distinct from 'array') then
      raise exception 'Invalid surface definition';
    end if;
  end if;
  if op='publish' then
    if params->>'scope'='company' and not admin then raise exception 'Company administrator required'; end if;
    insert into surface_private.publications(company_id,scope,creator,definition)
      values(company,params->>'scope',actor,doc) returning * into pub;
  else
    select * into pub from surface_private.publications
      where company_id=company and id=(params->>'id')::uuid for update;
    if not found or pub.revision is distinct from (params->>'revision')::uuid then
      raise exception 'Surface changed or unavailable. Refresh and review the latest version.';
    end if;
    manager := admin or (pub.scope='team' and pub.creator=actor);
    if op='request' then
      insert into surface_private.requests(company_id,publication,member,message)
        values(company,pub.id,actor,params->>'message')
        on conflict (company_id,publication,member) do update set message=excluded.message,id=excluded.id;
      return jsonb_build_object('requested',true);
    elsif op in ('replace','resolve') then
      if not manager and not (pub.scope='team' and exists (
        select from surface_private.editors where publication=pub.id and member=actor
      )) then raise exception 'Surface editor required'; end if;
      if op='resolve' then
        delete from surface_private.requests where publication=pub.id and id=(params->>'request')::uuid;
        if not found then raise exception 'Request changed or unavailable'; end if;
        return jsonb_build_object('resolved',true);
      end if;
    elsif not manager then raise exception 'Surface manager required';
    elsif op='remove' then
      delete from surface_private.publications where id=pub.id;
      return jsonb_build_object('removed',true);
    elsif op='editors' and pub.scope='team' and jsonb_typeof(params->'editors')='array' then
      delete from surface_private.editors where publication=pub.id;
      insert into surface_private.editors(company_id,publication,member)
        select company,pub.id,v::uuid from jsonb_array_elements_text(params->'editors') v;
    else raise exception 'Unknown surface action';
    end if;
    update surface_private.publications set revision=gen_random_uuid(),
      definition=case when op='replace' then doc else pub.definition end
      where id=pub.id returning * into pub;
  end if;
  return jsonb_build_object('id',pub.id,'revision',pub.revision);
end $$;
revoke all on function public.surface_library(uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.surface_library(uuid,text,jsonb) to authenticated;
