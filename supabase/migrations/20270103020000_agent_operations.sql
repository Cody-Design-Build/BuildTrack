-- Explicit projections only. No dynamic identifiers, row JSON, attachments or provider secrets.
create function permissions.agent_visible(tenant uuid, kind text, key text, payload jsonb)
returns boolean language plpgsql stable set search_path='' as $$
declare job text;
begin
  if coalesce(payload->>'privateFor','')<>'' then return false; end if;
  case kind
    when 'jobs.financials' then
      return permissions.agent_job_mode(tenant,'jobs','read',key)<>'disabled'
        and permissions.agent_job_mode(tenant,kind,'read',null)<>'disabled';
    when 'budgetLines' then
      select b.data->>'jobId' into job from public.records b where b.company_id=tenant
        and b.collection='budgets' and b.id=payload->>'budgetId' and coalesce(b.data->>'privateFor','')='';
      if job is null or permissions.agent_job_mode(tenant,'budgets','read',job)='disabled' then return false; end if;
    when 'notes' then
      if jsonb_typeof(payload->'about')='array' and jsonb_array_length(payload->'about')=1
        and payload#>>'{about,0,collection}'='jobs' then job:=payload#>>'{about,0,id}'; end if;
    else job:=payload->>'jobId';
  end case;
  -- The raw account policy requires sensitive access. Only the safe projection below is available.
  return permissions.agent_job_mode(tenant,kind,'read',job)<>'disabled'
    and (kind='accounts' or public.can_read_record(tenant,kind,key,payload));
end $$;
revoke all on function permissions.agent_visible(uuid,text,text,jsonb) from public,anon,authenticated,service_role;

create function permissions.agent_list(tenant uuid, args jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  kind text:=args->>'collection';
  fields text[];
  result jsonb;
begin
  if kind in ('jobLinks','projectLinks','memberships') then
    select coalesce(jsonb_agg(to_jsonb(q) order by q.id),'[]') into result from (
      select r.id,r.data#>>'{from,collection}' as "fromCollection",r.data#>>'{from,id}' as "fromId",
        r.data#>>'{to,collection}' as "toCollection",r.data#>>'{to,id}' as "toId",
        coalesce(r.data#>>'{properties,role}',r.data#>>'{properties,title}') as label
      from public.records r
      join public.records a on a.company_id=r.company_id and a.collection=r.data#>>'{from,collection}' and a.id=r.data#>>'{from,id}'
      join public.records b on b.company_id=r.company_id and b.collection=r.data#>>'{to,collection}' and b.id=r.data#>>'{to,id}'
      where r.company_id=tenant and r.collection='links' and split_part(r.id,':',1)=kind
        and r.id>coalesce(args->>'after','') and (not args?'id' or r.id=args->>'id')
        and (not args?'jobId' or (a.collection='jobs' and a.id=args->>'jobId'))
        and public.can_read_record(tenant,'links',r.id,r.data)
        and coalesce(a.data->>'privateFor','')='' and coalesce(b.data->>'privateFor','')=''
        and permissions.agent_job_mode(tenant,kind,'read',null)<>'disabled'
        and permissions.agent_job_mode(tenant,a.collection,'read',a.id)<>'disabled'
        and permissions.agent_job_mode(tenant,b.collection,'read',b.id)<>'disabled'
        and strpos(lower(coalesce(r.data#>>'{properties,role}',r.data#>>'{properties,title}','')),lower(coalesce(args->>'search','')))>0
      order by r.id limit 25) q;
    return result;
  end if;
  fields:=case
    when kind='jobs.financials' then array['name','total','projectedCost']
    when kind='accounts' then array['name','trade','phone','email','vendorStanding']
    when kind='people' then array['firstName','lastName','phone','email']
    when kind='team' then array['name','firstName','lastName','title']
    when kind='budgets' then array['number','title','status','kind','jobId','notes','updated']
    when kind='budgetLines' then array['budgetId','group','name','costCodeId','quantity','unit','unitCost','markup']
    when kind='costCodes' then array['number','name']
    when kind='bills' then array['number','title','status','jobId','date','due','vendorRef','notes','updated']
    when kind='invoices' then array['number','title','status','jobId','date','due','notes','updated']
    when kind='payments' then array['jobId','billId','invoiceId','amount','date','method','reference']
    when kind='expenses' then array['jobId','description','amount','date','costCodeId']
    when kind='notes' then array['body','kind','date']
    when kind='abouts' then array['body','updated']
    when kind='scheduleEntries' then array['name','title','start','end','jobId','date']
    when kind='activity' then array['jobId','date','title','doc','text','amount']
    when kind='projects' then array['name','title','status','jobId']
    when kind=any(array['bids','bidPackages','selections','orders','packages','packageParts']) then
      array['name','title','jobId','number','status','date','due','description','amount','area','product','orderStatus']
    when kind=any(array['libraryFiles','documentBundles','bundleFiles']) then array['name','title','updated','type']
  end;
  if fields is null then raise exception 'Collection denied' using errcode='42501'; end if;
  select coalesce(jsonb_agg(row_data order by id),'[]') into result from (
    select r.id, jsonb_build_object('id',r.id,'revision',r.xmin::text)||p.visible as row_data
    from public.records r
    cross join lateral (select coalesce(jsonb_object_agg(k,v),'{}') visible
      from jsonb_each(case when jsonb_typeof(r.data)='object' then r.data else '{}' end) e(k,v) where k=any(fields) and jsonb_typeof(v) in ('string','boolean','number')) p
    where r.company_id=tenant and r.collection=case when kind='jobs.financials' then 'jobs' else kind end
      and r.id>coalesce(args->>'after','') and permissions.agent_visible(tenant,kind,r.id,r.data)
      and (not args?'id' or r.id=args->>'id')
      and (not args?'jobId' or (case
        when kind='jobs.financials' then r.id
        when kind='budgetLines' then (select b.data->>'jobId' from public.records b
          where b.company_id=tenant and b.collection='budgets' and b.id=r.data->>'budgetId')
        when kind='notes' and r.data#>>'{about,0,collection}'='jobs'
          and jsonb_array_length(r.data->'about')=1 then r.data#>>'{about,0,id}'
        else p.visible->>'jobId' end)=args->>'jobId')
      and strpos(lower(p.visible::text),lower(coalesce(args->>'search','')))>0
    order by r.id limit 25
  ) rows;
  return result;
end $$;
revoke all on function permissions.agent_list(uuid,jsonb) from public,anon,authenticated,service_role;

create function permissions.agent_custom(tenant uuid, tool text, args jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  target uuid:=(args->>'collection')::uuid;
  resource text:='custom.'||target::text;
  op text;
  cells text[];
  result jsonb;
begin
  if tool='list_collections' then
    select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'fields',c.fields) order by c.name),'[]')
      into result from permissions.collections c where c.company_id=tenant
      and permissions.agent_job_mode(tenant,'custom.'||c.id::text,'read',null)<>'disabled';
    return result;
  end if;
  if target is null or permissions.agent_job_mode(tenant,resource,'read',null)='disabled'
    or not permissions.collection_allowed(tenant,target,'read')
  then raise exception 'Collection denied' using errcode='42501'; end if;
  if tool='list_rows' then
    select coalesce(jsonb_agg(to_jsonb(q) order by q.id),'[]') into result from (
      select id,revision,r.cells from permissions.collection_rows r where company_id=tenant and collection_id=target
        and id::text>coalesce(args->>'after','')
        and strpos(lower(array_to_string(r.cells,' ')),lower(coalesce(args->>'search','')))>0
      order by id limit 10) q;
    return result;
  end if;
  op:=case tool when 'create_row' then 'create' when 'update_row' then 'update' when 'delete_row' then 'delete' end;
  if op is null or permissions.agent_job_mode(tenant,resource,op,null)='disabled'
    or (op='create' and (args?'id' or args?'revision'))
    or (op<>'create' and (args->>'id' is null or args->>'revision' is null))
  then raise exception 'Collection change denied' using errcode='42501'; end if;
  if op<>'delete' then
    if jsonb_typeof(args->'cells') is distinct from 'array'
      or exists(select from jsonb_array_elements(args->'cells') v where jsonb_typeof(v)<>'string')
    then raise exception 'Invalid cells'; end if;
    cells:=array(select jsonb_array_elements_text(args->'cells'));
  end if;
  return jsonb_build_object('id',public.write_collection_row(tenant,target,(args->>'id')::uuid,
    (args->>'revision')::integer,cells));
end $$;
revoke all on function permissions.agent_custom(uuid,text,jsonb) from public,anon,authenticated,service_role;

-- Recording a payment never instructs a provider to transfer funds. The document lock
-- serializes competing Agent submissions. Reject stale balances and legacy invoices.
create function permissions.agent_payment(tenant uuid, kind text, doc jsonb, args jsonb, preview boolean)
returns jsonb language plpgsql set search_path='' as $$
declare
  job text:=doc->>'jobId';
  link text;
  total numeric;
  prior numeric;
  amount numeric:=(args->>'amount')::numeric;
  payment text:=gen_random_uuid()::text;
  stamp timestamptz:=clock_timestamp();
  paid boolean;
begin
  if job is null or permissions.agent_job_mode(tenant,'payments','read',job)='disabled'
    or (not preview and (permissions.agent_job_mode(tenant,'payments','record',job)='disabled'
    or jsonb_typeof(args->'amount') is distinct from 'number' or amount<=0 or amount<>round(amount,2)
    or coalesce(args->>'method','') not in ('Check','ACH','Credit card','Cash','Wire','Other')
    or coalesce(args->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or (args->>'date')::date>current_date or length(btrim(coalesce(args->>'reference',''))) not between 1 and 150))
  then raise exception 'Payment denied' using errcode='42501'; end if;
  if kind='bills' and doc->>'status'='Open' then
    link:='billId';
    select sum((v->>'amount')::numeric) into total from jsonb_array_elements(doc->'lines') v;
  elsif kind='invoices' and doc->>'status'='Sent' and jsonb_typeof(doc->'billedCents')='object'
    and jsonb_array_length(doc->'budgetIds')>0 and not exists(
      select from jsonb_array_elements_text(doc->'budgetIds') b
      where not exists(select from public.records p where p.company_id=tenant and p.collection='budgets'
        and p.id=b and p.data->>'jobId'=job and p.data->'moneyRule'='2'::jsonb))
  then
    link:='invoiceId';
    select sum((v->>'now')::numeric)/100 into total from jsonb_each(doc->'billedCents') e(k,v);
  else raise exception 'Payment denied' using errcode='42501'; end if;
  if exists(select from public.records r where r.company_id=tenant and r.collection='payments'
    and r.data->>link=doc->>'id' and (r.data->>'jobId' is distinct from job
      or coalesce(r.data->>'privateFor','')<>'' or lower(btrim(r.data->>'reference'))=lower(btrim(args->>'reference'))))
  then raise exception 'Duplicate or inaccessible payment'; end if;
  select coalesce(sum((data->>'amount')::numeric),0) into prior from public.records
    where company_id=tenant and collection='payments' and data->>link=doc->>'id';
  if preview then return jsonb_build_object('amount',total,'paid',prior,'balance',total-prior); end if;
  if total is null or total-prior is distinct from (args->>'balance')::numeric or amount>total-prior
  then raise exception 'Payment balance stale or invalid'; end if;
  paid:=amount=total-prior;
  insert into public.records(company_id,collection,id,data) values(tenant,'payments',payment,
    jsonb_build_object('id',payment,'jobId',job,link,doc->>'id','amount',amount,'method',args->>'method',
      'date',args->>'date','reference',btrim(args->>'reference'),'created',stamp,'notes',''));
  return jsonb_build_object('updated',stamp)||case when paid then jsonb_build_object('status','Paid',
    'statusDates',coalesce(doc->'statusDates','{}')||jsonb_build_object('Paid',(args->>'date')||'T12:00:00'))
    else '{}'::jsonb end;
end $$;
revoke all on function permissions.agent_payment(uuid,text,jsonb,jsonb,boolean) from public,anon,authenticated,service_role;

-- Use only exact-cent documents. Refuse incomplete cross-record context instead
-- of treating hidden lines, earlier invoices or legacy billing as zero.
create function permissions.agent_transition(tenant uuid, tool text, doc jsonb, args jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  job text:=doc->>'jobId';
  parent jsonb;
  stamp timestamptz:=clock_timestamp();
  line record;
  cents numeric;
  price numeric;
  contract numeric:=0;
  amount numeric:=0;
  prior numeric;
  pct numeric;
  previous numeric;
  charge numeric;
  frozen jsonb:='{}';
  progress jsonb:='{}';
  approving boolean:=tool in ('approve_budget','preview_budget');
  preview boolean:=tool in ('preview_budget','preview_invoice');
begin
  select data into parent from public.records where company_id=tenant and collection='jobs' and id=job for update;
  if not found or coalesce(parent->>'privateFor','')<>'' or
    permissions.agent_job_mode(tenant,'jobs','read',job)='disabled' or
    permissions.agent_job_mode(tenant,'budgets','read',job)='disabled' or
    permissions.agent_job_mode(tenant,'budgetLines','read',job)='disabled'
  then raise exception 'Financial context denied'; end if;
  if approving then
    if permissions.agent_job_mode(tenant,'budgets','approve',job)='disabled'
      or permissions.agent_job_mode(tenant,'jobs','update',job)='disabled'
      or permissions.agent_job_mode(tenant,'jobs.financials','read',job)='disabled'
      or permissions.agent_job_mode(tenant,'jobs.financials','update',job)='disabled'
      or doc->>'status' is distinct from 'Sent'
      or (doc?'signatureRequest' and (doc#>>'{signatureRequest,state}' is distinct from 'completed'
        or jsonb_typeof(doc->'signedCopy') is distinct from 'object'))
      or (not preview and (length(btrim(coalesce(args->>'signedBy',''))) not between 1 and 150
      or coalesce(args->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (args->>'date')::date>current_date))
    then raise exception 'Budget approval denied'; end if;
  else
    if permissions.agent_job_mode(tenant,'invoices','issue',job)='disabled'
      or doc->>'status' is distinct from 'Draft'
      or jsonb_typeof(doc->'budgetIds') is distinct from 'array'
      or jsonb_array_length(doc->'budgetIds')<>(select count(distinct v) from jsonb_array_elements_text(doc->'budgetIds') v)
      or exists(select from jsonb_array_elements_text(doc->'budgetIds') b where not exists(
        select from public.records r where r.company_id=tenant and r.collection='budgets'
        and r.id=b and r.data->>'jobId'=job and r.data->>'status'='Approved'))
      or exists(select from public.records r where r.company_id=tenant and r.collection='invoices'
        and r.data->>'jobId'=job and r.data->>'status' in ('Sent','Paid')
        and (jsonb_typeof(r.data->'billedCents') is distinct from 'object'
          or coalesce(r.data->>'privateFor','')<>''))
    then raise exception 'Invoice issue denied'; end if;
  end if;
  if exists(select from public.records b where b.company_id=tenant and b.collection='budgets'
    and b.data->>'jobId'=job and (b.data->>'status'='Approved' or (approving and b.id=doc->>'id'))
    and (b.data->'moneyRule' is distinct from '2'::jsonb or coalesce(b.data->>'privateFor','')<>''))
  then raise exception 'Legacy or incomplete budget context denied'; end if;

  for line in select l.id,l.data,b.id as budget from public.records b join public.records l
    on l.company_id=b.company_id and l.collection='budgetLines' and l.data->>'budgetId'=b.id
    where b.company_id=tenant and b.collection='budgets' and b.data->>'jobId'=job
      and (case when approving then b.data->>'status'='Approved' or b.id=doc->>'id'
        else doc->'budgetIds' ? b.id end)
  loop
    price:=round((line.data->>'quantity')::numeric*(line.data->>'unitCost')::numeric*(100+(line.data->>'markup')::numeric));
    if price is null or coalesce(line.data->>'privateFor','')<>'' then raise exception 'Invalid budget line'; end if;
    if approving then
      contract:=contract+price;
      if line.budget=doc->>'id' then amount:=amount+price; end if;
    else
      select coalesce(sum((r.data#>>array['billedCents',line.id,'now'])::numeric),0),
        coalesce(sum(coalesce((r.data#>>array['progress',line.id])::numeric-
          coalesce((r.data#>>array['billedFrom',line.id])::numeric,0),0)),0)
        into prior,previous from public.records r where r.company_id=tenant and r.collection='invoices'
        and r.data->>'jobId'=job and r.data->>'status' in ('Sent','Paid');
      pct:=coalesce((doc#>>array['progress',line.id])::numeric,previous);
      if pct not between 0 and 100 then raise exception 'Invalid progress'; end if;
      cents:=round(price*pct/100);
      charge:=case when cents<>round(price*previous/100) or pct>=100 then cents-prior else 0 end;
      progress:=progress||jsonb_build_object(line.id,previous);
      frozen:=frozen||jsonb_build_object(line.id,jsonb_build_object('before',prior,'now',charge));
      amount:=amount+charge;
    end if;
  end loop;
  if preview then return jsonb_strip_nulls(jsonb_build_object('amount',amount/100,
    'contractTotal',case when approving then contract/100 end)); end if;
  if amount=0 or amount is distinct from (args->>'amount')::numeric*100 then raise exception 'Document amount stale'; end if;
  if approving then
    if contract is distinct from (args->>'contractTotal')::numeric*100 then raise exception 'Contract total stale'; end if;
    update public.records set data=data||jsonb_build_object('total',floor(contract/100+0.5)),origin=null
      where company_id=tenant and collection='jobs' and id=job;
    return jsonb_build_object('status','Approved','updated',stamp,'approval',
      jsonb_build_object('signedBy',btrim(args->>'signedBy'),'date',args->>'date'),
      'statusDates',coalesce(doc->'statusDates','{}')||jsonb_build_object('Approved',(args->>'date')||'T12:00:00'));
  end if;
  return jsonb_build_object('status','Sent','updated',stamp,'billedFrom',progress,'billedCents',frozen,
    'statusDates',coalesce(doc->'statusDates','{}')||jsonb_build_object('Sent',stamp));
end $$;
revoke all on function permissions.agent_transition(uuid,text,jsonb,jsonb) from public,anon,authenticated,service_role;

create function public.agent_operations(company uuid, tool text, args jsonb, reviewed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  kind text:=args->>'collection';
  item public.records%rowtype;
  field text:=args->>'field';
  patch jsonb;
begin
  if jsonb_typeof(args) is distinct from 'object'
    or not exists(select from public.restricted_workspace_access() w where w.company_id=company and w.chat)
  then raise exception 'Agent access denied' using errcode='42501'; end if;
  -- Only the supervisor sees the target before the live review card. The worker
  -- never supplies the record label, prior cells or financial document number.
  if tool='review_target' then
    if args->>'operation' in ('create_row','update_row','delete_row') then
      if permissions.agent_job_mode(company,'custom.'||kind,'read',null)='disabled' or
        permissions.agent_job_mode(company,'custom.'||kind,split_part(args->>'operation','_',1),null)='disabled'
      then raise exception 'Collection denied'; end if;
      select jsonb_build_object('collectionName',c.name,'fields',c.fields,'before',r.cells) into patch
        from permissions.collections c left join permissions.collection_rows r
        on r.company_id=c.company_id and r.collection_id=c.id and r.id::text=args->>'id'
          and r.revision::text=args->>'revision'
        where c.company_id=company and c.id::text=kind
          and (args->>'operation'='create_row' or r.id is not null);
    elsif kind in ('jobs.financials','budgets','bills','invoices') then
      select jsonb_strip_nulls(jsonb_build_object('number',r.data->>'number',
        'title',coalesce(r.data->>'title',r.data->>'name'),'jobId',r.data->>'jobId',
        'status',r.data->>'status','before',case when kind='jobs.financials' and args->>'operation'='set_projected_cost' then r.data->'projectedCost'
          when kind<>'jobs.financials' and args->>'field' in ('title','notes') then r.data->(args->>'field') end)) into patch
      from public.records r where r.company_id=company and r.id=args->>'id' and r.xmin::text=args->>'revision'
        and r.collection=case when kind='jobs.financials' then 'jobs' else kind end
        and permissions.agent_visible(company,kind,r.id,r.data);
    end if;
    if patch is null then raise exception 'Record denied or stale'; end if;
    return patch;
  end if;
  if reviewed is not true then raise exception 'Review required, operation denied'; end if;
  if tool='list_records' then return permissions.agent_list(company,args); end if;
  if tool in ('list_collections','list_rows','create_row','update_row','delete_row') then
    return permissions.agent_custom(company,tool,args);
  end if;
  if tool='bank_register' and public.banking_access(company)='reader'
    and permissions.agent_job_mode(company,'banking.accounts','read',null)<>'disabled'
    and permissions.agent_job_mode(company,'banking.transactions','read',null)<>'disabled'
  then return '{"authorized":true}'; end if;
  if kind is null or kind not in ('jobs.financials','budgets','bills','invoices')
  then raise exception 'Action denied' using errcode='42501'; end if;
  select * into item from public.records r where r.company_id=company
    and r.collection=case when kind='jobs.financials' then 'jobs' else kind end
    and r.id=args->>'id' and r.xmin::text=args->>'revision' for update;
  if not found or permissions.agent_visible(company,kind,item.id,item.data) is not true
  then raise exception 'Record denied or stale' using errcode='42501'; end if;
  if item.data->>'id' is distinct from item.id then raise exception 'Record denied'; end if;
  if tool='preview_financial' then
    if kind='budgets' then return permissions.agent_transition(company,'preview_budget',item.data,args); end if;
    if kind='invoices' and item.data->>'status'='Draft' then
      return permissions.agent_transition(company,'preview_invoice',item.data,args);
    end if;
    return permissions.agent_payment(company,kind,item.data,args,true);
  end if;
  perform set_config('buildtrack.change',jsonb_build_object('description','Reviewed Agent '||tool)::text,true);
  if (tool='approve_budget' and kind='budgets') or (tool='issue_invoice' and kind='invoices') then
    patch:=permissions.agent_transition(company,tool,item.data,args);
  elsif tool='record_payment' and kind in ('bills','invoices') then
    patch:=permissions.agent_payment(company,kind,item.data,args,false);
  elsif tool='edit_draft' and kind in ('budgets','bills','invoices') and item.data->>'status'='Draft'
    and permissions.agent_job_mode(company,kind,'edit_draft',null)<>'disabled'
    and field in ('title','notes') and jsonb_typeof(args->'value')='string'
    and length(args->>'value')<=4000 then
    patch:=jsonb_build_object(field,args->'value','updated',clock_timestamp());
    if kind='budgets' and jsonb_typeof(item.data->'contract')='object' then
      patch:=patch||jsonb_build_object('contract',(item.data->'contract')||'{"reviewed":false}'::jsonb);
    end if;
  elsif tool='set_projected_cost' and kind='jobs.financials'
    and permissions.agent_job_mode(company,'jobs','update',item.id)<>'disabled'
    and permissions.agent_job_mode(company,kind,'update',null)<>'disabled'
    and jsonb_typeof(args->'value')='number' and (args->>'value')::numeric between 0 and 999999999.99
    and round((args->>'value')::numeric,2)=(args->>'value')::numeric then
    patch:=jsonb_build_object('projectedCost',args->'value');
  else raise exception 'Financial change denied' using errcode='42501'; end if;
  update public.records set data=item.data||patch,origin=null
    where company_id=company and collection=item.collection and id=item.id;
  if tool in ('issue_invoice','approve_budget','record_payment') then
    declare
      event_id text:=gen_random_uuid()::text;
    begin
      insert into public.records(company_id,collection,id,data) values(company,'activity',event_id,
        jsonb_build_object('id',event_id,'jobId',item.data->>'jobId','date',clock_timestamp(),
          'partyId',coalesce(item.data->>'partyId',item.data->>'vendorId',''),
          case kind when 'bills' then 'billId' when 'budgets' then 'budgetId' else 'invoiceId' end,item.id,
          'title',coalesce(item.data->>'title',''),'doc',coalesce(item.data->>'number',item.id),
          'amount',round((args->>'amount')::numeric),'color','#2563eb','text',
          case tool when 'issue_invoice' then 'Marked as sent' when 'approve_budget' then 'Recorded customer signature'
          else case when kind='bills' then 'Vendor payment recorded' else 'Customer payment recorded' end end));
    end;
  end if;
  perform set_config('buildtrack.change','',true);
  return jsonb_build_object('id',item.id,'changed',true);
end $$;
revoke all on function public.agent_operations(uuid,text,jsonb,boolean) from public,anon,service_role;
grant execute on function public.agent_operations(uuid,text,jsonb,boolean) to authenticated;
