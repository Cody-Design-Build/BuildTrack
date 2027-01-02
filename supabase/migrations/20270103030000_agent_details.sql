-- These grants never match raw record INSERT/UPDATE policies.
insert into permissions.actions
select unnest(array['accounts','people','team','costCodes','expenses','projects','scheduleEntries',
  'notes','abouts','bids','bidPackages','selections','orders','packages','libraryFiles',
  'jobLinks','projectLinks','memberships','budgetLines']), 'edit_details'
union all select unnest(array['expenses','scheduleEntries','notes','budgetLines']), 'edit_details_assigned'
union all select unnest(array['accounts','people','projects','scheduleEntries','notes','costCodes']), 'add_record';

-- Preserve one supervisor endpoint and keep the original operations private.
alter function public.agent_operations(uuid,text,jsonb,boolean) set schema permissions;
revoke all on function permissions.agent_operations(uuid,text,jsonb,boolean) from authenticated;

create function public.agent_operations(company uuid, tool text, args jsonb, reviewed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  op text:=case when tool='review_target' then args->>'operation' else tool end;
  kind text:=args->>'collection';
  field text:=args->>'field';
  val text:=btrim(args->>'value');
  job text:=args->>'jobId';
  target text:=args->>'id';
  item jsonb;
  parent jsonb;
  label text;
  patch jsonb;
  stamp timestamptz:=clock_timestamp();
  relation boolean:=kind in ('jobLinks','projectLinks','memberships');
  storage text:=case when relation then 'links' else kind end;
  adding boolean:=op='create_record';
  action_name text;
  page jsonb;
begin
  if op is null or op not in ('edit_record','create_record') then
    page:=permissions.agent_operations(company,tool,args,reviewed);
    if tool='list_records' and relation then
      select coalesce(jsonb_agg(entry||jsonb_build_object('revision',r.xmin::text) order by r.id),'[]') into page
        from jsonb_array_elements(page) entry join public.records r
        on r.company_id=company and r.collection='links' and r.id=entry->>'id';
    end if;
    return page;
  end if;
  if kind is null or jsonb_typeof(args->'value') is distinct from 'string'
    or length(val) not between 1 and 4000 or (tool<>'review_target' and reviewed is not true)
    or not exists(select from public.restricted_workspace_access() w where w.company_id=company and w.chat)
  then raise exception 'Write denied'; end if;

  if adding then
    if args - array['collection','operation','value'] - (case kind
      when 'people' then array['lastName'] when 'costCodes' then array['number']
      when 'scheduleEntries' then array['jobId','start','end']
      when 'projects' then array['jobId'] when 'tasks' then array['jobId'] when 'notes' then array['jobId']
      else array[]::text[] end) <> '{}'::jsonb then raise exception 'Unexpected input denied'; end if;
    target:=gen_random_uuid()::text;
    action_name:=case when kind in ('jobs','tasks') then 'create' else 'add_record' end;
    if kind in ('tasks','projects','scheduleEntries','notes') then
      select data into parent from public.records where company_id=company and collection='jobs' and id=job for share;
      if not found or coalesce(parent->>'privateFor','')<>'' or permissions.agent_job_mode(company,'jobs','read',job)='disabled'
      then raise exception 'Job denied'; end if;
      label:=parent->>'name';
    elsif job is not null then raise exception 'Unexpected job denied'; end if;
    patch:=case kind
      when 'jobs' then jsonb_build_object('name',val,'address','','status','Lead','start','','end','','progress',0)
      when 'tasks' then jsonb_build_object('name',val,'jobId',job,'partyId','','due','','type','Task','assignees','[]'::jsonb,'done',false)
      when 'projects' then jsonb_build_object('name',val,'jobId',job,'ownerId','','status','Planned','created',stamp,'updated',stamp)
      when 'notes' then jsonb_build_object('about',jsonb_build_array(jsonb_build_object('collection','jobs','id',job)),
        'body',val,'kind','note','byAgent',true,'author','','date',current_date,'created',stamp,'updated',stamp)
      when 'accounts' then jsonb_build_object('name',val,'types','["Other"]'::jsonb,'phone','','email','','address','','notes','','color','#2563eb')
      when 'people' then jsonb_build_object('firstName',val,'lastName',coalesce(args->>'lastName',''),'phone','','email','','address','','notes','')
      when 'scheduleEntries' then jsonb_build_object('name',val,'jobId',job,'start',args->>'start','end',args->>'end','crewIds','[]'::jsonb,'progress',0)
      when 'costCodes' then jsonb_build_object('name',val,'number',args->>'number')
    end;
    if patch is null or (kind='scheduleEntries' and
      (coalesce(args->>'start','') !~ '^\d{4}-\d\d-\d\d$' or coalesce(args->>'end','') !~ '^\d{4}-\d\d-\d\d$'
       or (args->>'start')::date>(args->>'end')::date))
      or (kind='costCodes' and length(btrim(coalesce(args->>'number',''))) not between 1 and 30)
      or length(coalesce(args->>'lastName',''))>150
      or permissions.agent_job_mode(company,kind,'read',job)='disabled'
    then raise exception 'Creation denied'; end if;
    patch:=patch||jsonb_build_object('id',target);
  else
    if args - array['collection','operation','field','value','id','revision'] <> '{}'::jsonb then raise exception 'Unexpected input denied'; end if;
    action_name:='edit_details';
    select data into item from public.records where company_id=company and collection=storage and id=target
      and xmin::text=args->>'revision' for update;
    if not found or coalesce(item->>'privateFor','')<>'' then raise exception 'Stale or denied'; end if;
    job:=item->>'jobId';
    if relation then
      if jsonb_array_length(permissions.agent_list(company,jsonb_build_object('collection',kind,'id',target)))<>1
      then raise exception 'Relationship denied'; end if;
      if jsonb_typeof(item->'properties') is distinct from 'object' then raise exception 'Relationship denied'; end if;
      item:=item->'properties';
      job:=null;
    elsif permissions.agent_visible(company,kind,target,item) is not true then raise exception 'Read denied';
    end if;
    if kind='notes' then
      if jsonb_array_length(item->'about') is distinct from 1 or item#>>'{about,0,collection}' is distinct from 'jobs'
      then raise exception 'Note denied'; end if;
      job:=item#>>'{about,0,id}';
    elsif kind='budgetLines' then
      select data into parent from public.records where company_id=company and collection='budgets' and id=item->>'budgetId' for update;
      job:=parent->>'jobId';
      if parent->>'status' is distinct from 'Draft' or permissions.agent_job_mode(company,'budgets','edit_draft',job)='disabled'
      then raise exception 'Draft denied'; end if;
    end if;
    if (case
      when kind in ('projects','scheduleEntries','costCodes') then field='name'
      when kind='accounts' then field in ('name','trade','phone')
      when kind='people' then field in ('firstName','lastName','phone')
      when kind in ('team','memberships') then field='title'
      when kind in ('projectLinks','jobLinks') then field='role'
      when kind in ('notes','abouts') then field='body'
      when kind='expenses' then field='description'
      when kind='bids' then field='notes' and item->>'status' in ('Invited','Received')
      when kind='bidPackages' then field='title' and item->>'status'='Draft'
      when kind='packages' then field='name' and item->>'status'='Draft'
      when kind='budgetLines' then field='name'
      when kind in ('orders','selections') then field in ('title','notes')
      when kind='libraryFiles' then field='alias'
    end) is not true then raise exception 'Field denied'; end if;
    label:=coalesce(item->>'name',item->>'title',item->>'firstName',item->>'number');
    patch:=jsonb_build_object(field,val);
    if kind in ('projects','notes','abouts','orders','selections','packages','bidPackages') then
      patch:=patch||jsonb_build_object('updated',stamp);
    end if;
    if kind='abouts' then patch:=patch||jsonb_build_object('version',coalesce((item->>'version')::int,0)+1,'updatedBy','Agent','byAgent',true); end if;
    if kind='notes' then patch:=patch||'{"byAgent":true}'::jsonb; end if;
  end if;
  if permissions.agent_job_mode(company,kind,action_name,job)='disabled'
    or (field is distinct from 'body' and field is distinct from 'notes' and kind<>'notes' and length(val)>250)
  then raise exception 'Write denied'; end if;
  if tool='review_target' then
    return jsonb_strip_nulls(jsonb_build_object('label',label,'jobId',job,'before',item->>field));
  end if;
  perform set_config('buildtrack.change',jsonb_build_object('description','Reviewed Agent '||tool)::text,true);
  if adding then
    insert into public.records(company_id,collection,id,data) values(company,kind,target,patch);
  else
    if kind='budgetLines' then
      update public.records set origin=null,data=jsonb_set(data,'{contract,reviewed}','false')||jsonb_build_object('updated',stamp)
        where company_id=company and collection='budgets' and id=item->>'budgetId';
    end if;
    -- Validate the already authorized endpoints while the projection is still in scope.
    if relation then set constraints public.validate_link_targets immediate; end if;
    update public.records set origin=null,data=case when relation then jsonb_set(data,'{properties}',item||patch) else data||patch end
      where company_id=company and collection=storage and id=target;
    if relation then set constraints public.validate_link_targets deferred; end if;
  end if;
  perform set_config('buildtrack.change','',true);
  return jsonb_build_object('id',target,'changed',true);
end $$;
revoke all on function public.agent_operations(uuid,text,jsonb,boolean) from public,anon,service_role;
grant execute on function public.agent_operations(uuid,text,jsonb,boolean) to authenticated;
