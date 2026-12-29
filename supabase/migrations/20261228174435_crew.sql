create schema crew_private;
revoke all on schema crew_private from public, anon, authenticated, service_role;

create table crew_private.access (
  company uuid not null,
  member uuid not null,
  privilege text not null check (privilege in ('pm', 'reviewer', 'payroll')),
  jobs text[] not null,
  shop boolean not null,
  primary key (company, member),
  foreign key (company,member) references public.company_members on delete cascade
);

create table crew_private.requests (
  company uuid references public.companies on delete cascade,
  revision bigint not null,
  actor uuid not null,
  request_id text not null check (length(request_id) between 1 and 128),
  command jsonb not null,
  recorded_at timestamptz not null default now(),
  primary key (company,revision),
  unique (company,actor,request_id)
);

create table crew_private.links (
  company uuid references public.companies on delete cascade,
  person text,
  team text not null,
  primary key (company,person),
  unique (company,team)
);

create table crew_private.rates (
  company uuid references public.companies on delete cascade,
  person text,
  effective date,
  cents integer not null check (cents between 1 and 10000000),
  primary key (company,person,effective)
);

create table crew_private.mappings (
  company uuid references public.companies on delete cascade,
  person text,
  employee text not null check (length(employee) between 1 and 128),
  primary key (company,person),
  unique (company,employee)
);

create table crew_private.entries (
  company uuid references public.companies on delete cascade,
  id text default gen_random_uuid()::text,
  person text not null,
  worker text not null,
  day date not null,
  job text not null,
  site text not null check (length(site) between 1 and 300),
  minutes integer not null check (minutes between 0 and 1440),
  starts integer check (starts between 0 and 1439),
  rest integer not null check (rest between 0 and 1439),
  status text not null check (status in ('planned','draft','submitted','approved','cancelled','absent')),
  assignment text,
  series text,
  source text not null check (length(source) <= 500),
  reason text check (length(reason) <= 500),
  actor uuid not null,
  updated timestamptz not null default now(),
  history jsonb not null,
  snapshot integer,
  batch text,
  primary key (company,id),
  foreign key (company,assignment) references crew_private.entries,
  check (coalesce(starts,0) + minutes + rest <= 1440)
);
create index crew_days on crew_private.entries(company,person,day);
create index crew_assignments on crew_private.entries(company,assignment) where assignment is not null;

create function crew_private.record_change() returns trigger
language plpgsql set search_path = '' as $$
declare
  signed_by text;
begin
  select email into signed_by from auth.users where id=new.actor;
  new.history := coalesce(old.history,'[]'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
    'actor',coalesce(signed_by,new.actor::text),'updated',new.updated,'status',new.status,'reason',new.reason
  ));
  return new;
end;
$$;
create trigger crew_entry_audit before insert or update of status on crew_private.entries
  for each row execute function crew_private.record_change();

create table crew_private.batches (
  company uuid references public.companies on delete cascade,
  id text check (length(id) between 1 and 128),
  first_day date not null,
  last_day date not null,
  payday date not null,
  schedule text not null check (length(schedule) between 1 and 150),
  allocations jsonb not null,
  void boolean not null default false,
  primary key (company,id)
);
alter table crew_private.entries add foreign key (company,batch) references crew_private.batches;

create table crew_private.payments (
  company uuid references public.companies on delete cascade,
  id text check (length(id) between 1 and 128),
  batch text not null,
  entry text not null,
  minutes integer not null check (minutes between 1 and 1440),
  amount bigint not null check (amount between 1 and 1000000000),
  paid date not null,
  evidence text not null check (length(evidence) between 1 and 300),
  run text not null check (length(run) between 1 and 150),
  reversal text,
  actor uuid not null,
  primary key (company,id),
  foreign key (company,batch) references crew_private.batches,
  foreign key (company,entry) references crew_private.entries,
  foreign key (company,reversal) references crew_private.payments,
  unique (company,reversal)
);
create unique index crew_payment_evidence on crew_private.payments(company,batch,entry,evidence) where reversal is null;

create function crew_private.work_day(val text) returns date
language plpgsql immutable set search_path = '' as $$
begin
  if val is null or val !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Choose a valid calendar date'; end if;
  return val::date;
end;
$$;

create function crew_private.employee(c uuid, person_id text) returns text
language plpgsql set search_path = '' as $$
declare worker text;
begin
  select trim(concat_ws(' ',data->>'firstName',data->>'lastName')) into worker
  from public.records where company_id=c and collection='people' and id=person_id
    and data->'isEmployee'='true'::jsonb for share;
  if not found then raise exception 'Choose an employee from this company'; end if;
  return worker;
end;
$$;

create function crew_private.in_scope(a crew_private.access, job_id text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(a.privilege in ('owner','payroll') or
    case when job_id='' then a.shop else job_id=any(a.jobs) end, false)
$$;

create function crew_private.rate_on(c uuid, person_id text, workday date) returns integer
language sql stable set search_path = '' as $$
  select cents from crew_private.rates where company=c and person=person_id and effective<=workday order by effective desc limit 1
$$;

create function crew_private.visible_entries(a crew_private.access, plans_only boolean) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id',id,'personId',person,'day',day,'site',site,'jobId',job,'start',starts,'minutes',minutes,
      'breakMinutes',rest,'assignmentId',assignment,'series',series,'status',status,'reason',reason,'source',source,
      'updated',updated,'actor',history#>>'{-1,actor}','worker',worker,'history',history,'locked',batch is not null)) order by day,id)
      from crew_private.entries where company=a.company and crew_private.in_scope(a,job) and (not plans_only or status='planned')),'[]')
$$;

create function crew_private.state(a crew_private.access) returns jsonb
language sql stable set search_path = '' as $$
  with scope as (select a.company as c, a.privilege in ('owner','payroll') as payroll)
  select jsonb_build_object(
    'revision', coalesce((select max(revision) from crew_private.requests where company=c),0),
    'role',a.privilege,'shop',a.shop,'jobIds',a.jobs,
    'grants', coalesce((select jsonb_agg(jsonb_build_object('userId',member,'role',privilege,'shop',shop,'jobIds',jobs))
      from crew_private.access where company=c and a.privilege='owner'),'[]'),
    'links',coalesce((select jsonb_object_agg(person,team) from crew_private.links where company=c),'{}'),
    'entries',crew_private.visible_entries(a,false),
    'rates',coalesce((select jsonb_agg(jsonb_build_object('personId',person,'day',effective,'cents',cents) order by effective)
      from crew_private.rates where company=c and payroll),'[]'),
    'mappings',coalesce((select jsonb_object_agg(person,employee) from crew_private.mappings where company=c and payroll),'{}'),
    'snapshots',coalesce((select jsonb_object_agg(id,coalesce(snapshot,0)) from crew_private.entries
      where company=c and status='approved' and payroll),'{}'),
    'batches',coalesce((select jsonb_agg(jsonb_build_object('id',id,'start',first_day,'end',last_day,'payday',payday,
      'schedule',schedule,'allocations',allocations,'void',void) order by payday,id) from crew_private.batches where company=c and payroll),'[]'),
    'payments',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',id,'batchId',batch,'entryId',entry,
      'minutes',minutes,'amount',amount,'day',paid,'reference',evidence,'run',run,'reversalOf',reversal)) order by paid,id)
      from crew_private.payments where company=c and payroll),'[]')
  ) from scope
$$;

create function crew_private.save_shifts(a crew_private.access, cmd jsonb, today date) returns void
language plpgsql set search_path = '' as $$
declare
  planned boolean := (cmd->>'planned')::boolean;
  series_id text := gen_random_uuid()::text;
  row_data jsonb;
  shift crew_private.entries;
  previous crew_private.entries;
  confirmed text[] := '{}';
begin
  if planned is null or coalesce(jsonb_array_length(cmd->'rows'),0) not between 1 and 500 then
    raise exception 'Choose between 1 and 500 shifts';
  end if;
  if cmd->>'replaceId' is not null then
    select * into previous from crew_private.entries where company=a.company and id=cmd->>'replaceId'
      and status=(case when planned then 'planned' else 'draft' end) and crew_private.in_scope(a,job);
    if not found or exists (select from crew_private.entries where company=a.company and assignment=previous.id and status<>'cancelled') then
      raise exception 'This entry cannot be replaced';
    end if;
    update crew_private.entries set status='cancelled', updated=now(), actor=a.member
      where company=a.company and id=previous.id;
    series_id := coalesce(previous.series,series_id);
  end if;

  for row_data in select value from jsonb_array_elements(cmd->'rows') loop
    shift.company := a.company;
    shift.id := gen_random_uuid()::text;
    shift.person := row_data->>'personId';
    shift.worker := crew_private.employee(a.company,shift.person);
    shift.day := crew_private.work_day(row_data->>'day');
    shift.job := row_data->>'jobId';
    shift.site := trim(row_data->>'site');
    shift.minutes := (row_data->>'minutes')::integer;
    shift.starts := (row_data->>'start')::integer;
    shift.rest := coalesce((row_data->>'breakMinutes')::integer,0);
    shift.reason := nullif(trim(row_data->>'reason'),'');
    shift.source := trim(coalesce(cmd->>'source',''));
    shift.actor := a.member;
    shift.updated := now();
    shift.status := case when planned then 'planned' else 'draft' end;
    shift.series := case when planned then series_id end;
    shift.assignment := row_data->>'assignmentId';

    if shift.job is null or not crew_private.in_scope(a,shift.job) or (shift.job<>'' and not exists (
      select from public.records where company_id=a.company and collection='jobs' and id=shift.job for share
    )) then raise exception 'Choose an accessible job or site'; end if;
    if shift.assignment is not null then
      if planned or not exists (select from crew_private.entries where company=a.company and id=shift.assignment
        and status='planned' and person=shift.person and day=shift.day and crew_private.in_scope(a,job)) then
        raise exception 'Choose an active assignment for this employee';
      end if;
      if not (shift.assignment=any(confirmed)) and shift.assignment is distinct from previous.assignment and
         exists (select from crew_private.entries where company=a.company and assignment=shift.assignment and status<>'cancelled') then
        raise exception 'This assignment has already been confirmed';
      end if;
      confirmed := array_append(confirmed,shift.assignment);
    end if;
    if not planned then
      if shift.day>today or shift.minutes<=0 then raise exception 'Enter positive hours for a day already worked'; end if;
      if (select coalesce(sum(minutes),0)+shift.minutes>1440 from crew_private.entries
          where company=a.company and person=shift.person and day=shift.day and status in ('draft','submitted','approved')) then
        raise exception 'Reported time exceeds 24 hours in one day';
      end if;
      if exists (select from crew_private.entries where company=a.company and person=shift.person and day=shift.day
        and status in ('draft','submitted','approved') and starts<shift.starts+shift.minutes+shift.rest and shift.starts<starts+minutes+rest) then
        raise exception 'Reported times overlap';
      end if;
      if shift.reason is null and exists (select from crew_private.entries where company=a.company and person=shift.person and day=shift.day
        and status in ('draft','submitted','approved') and job=shift.job and site=shift.site and minutes=shift.minutes
        and starts is not distinct from shift.starts) then raise exception 'Explain the duplicate entry'; end if;
    end if;
    insert into crew_private.entries select shift.*;
  end loop;
end;
$$;

create function crew_private.transition(a crew_private.access, cmd jsonb, today date) returns void
language plpgsql set search_path = '' as $$
declare
  item text;
  original crew_private.entries;
  target text := cmd->>'status';
  explanation text := nullif(trim(cmd->>'reason'),'');
begin
  if coalesce(jsonb_array_length(cmd->'ids'),0) not between 1 and 500 then raise exception 'Select entries to change'; end if;
  for item in select jsonb_array_elements_text(cmd->'ids') loop
    select * into original from crew_private.entries where company=a.company and id=item
      and batch is null and crew_private.in_scope(a,job);
    if not found then raise exception 'This entry is locked or unavailable'; end if;
    if (case target
      when 'cancelled' then original.status in ('planned','draft') and explanation is not null and not exists (
        select from crew_private.entries where company=a.company and assignment=item and status<>'cancelled')
      when 'submitted' then original.status='draft'
      when 'approved' then original.status='submitted' and a.privilege in ('owner','payroll','reviewer')
      when 'draft' then original.status in ('submitted','approved') and a.privilege in ('owner','payroll','reviewer') and explanation is not null
      when 'absent' then original.status='planned' and original.day<=today and explanation is not null and not exists (
        select from crew_private.entries where company=a.company and assignment=item and status<>'cancelled')
      else false end) is not true then raise exception 'This status change is not allowed'; end if;
    update crew_private.entries set status=target, reason=coalesce(explanation,reason),actor=a.member,updated=now(),
      snapshot=case when target='approved' then crew_private.rate_on(a.company,person,day) end
      where company=a.company and id=item;
  end loop;
end;
$$;

create function crew_private.prepare(c uuid, b jsonb, today date) returns void
language plpgsql set search_path = '' as $$
declare
  first_day date := crew_private.work_day(b->>'start');
  last_day date := crew_private.work_day(b->>'end');
  payday date := crew_private.work_day(b->>'payday');
  allocations jsonb;
  complete boolean;
begin
  if last_day>today or last_day-first_day not between 0 and 365 or payday<last_day then
    raise exception 'Check payroll period and payday';
  end if;
  if coalesce(jsonb_array_length(b->'allocations'),0) not between 1 and 10000 then raise exception 'Select payable hours'; end if;
  with lines as (
    select l->>'entryId' as ref,l->>'category' as category,(l->>'minutes')::integer as qty,(l->>'cents')::integer as cents,ord
      from jsonb_array_elements(b->'allocations') with ordinality as t(l,ord)
  ), portions as (
    select *,sum(qty) over (partition by ref) as total,count(*) over (partition by ref,category) as repeats from lines
  )
  select jsonb_agg(jsonb_build_object('entryId',e.id,'category',p.category,'minutes',p.qty,'cents',e.snapshot,
    'personId',e.person,'employeeId',m.employee,'worker',e.worker,'day',e.day,'jobId',e.job,'site',e.site) order by p.ord),
    bool_and((e.status='approved' and e.batch is null and e.day between first_day and last_day
      and p.cents=e.snapshot and e.snapshot=crew_private.rate_on(c,e.person,e.day) and m.employee is not null
      and p.qty>0 and p.total=e.minutes and p.repeats=1 and p.category in ('regular','overtime','double')) is true)
    into allocations,complete
    from portions p left join crew_private.entries e on e.company=c and e.id=p.ref
    left join crew_private.mappings m on m.company=c and m.person=e.person;
  if complete is not true then raise exception 'Check approved minutes, rates, Gusto mappings and existing batches'; end if;
  insert into crew_private.batches(company,id,first_day,last_day,payday,schedule,allocations)
    values(c,b->>'id',first_day,last_day,payday,trim(b->>'schedule'),allocations);
  update crew_private.entries set batch=b->>'id'
    where company=c and id in (select line->>'entryId' from jsonb_array_elements(allocations) as line);
end;
$$;

create function crew_private.gross_cents(c uuid, batch_id text, ref text) returns bigint
language sql stable set search_path = '' as $$
  with priced as (
    select line->>'entryId' as entry, line->>'personId' as person, ord,
      (line->>'minutes')::numeric * (line->>'cents')::numeric *
        case line->>'category' when 'regular' then 2 when 'overtime' then 3 when 'double' then 4 end as units
    from crew_private.batches b cross join lateral jsonb_array_elements(b.allocations) with ordinality as t(line,ord)
    where b.company=c and b.id=batch_id and not b.void
  ), cumulative as (
    select entry,units,sum(units) over(partition by person order by ord) as through_row from priced
  )
  select sum(round(through_row/120) - round((through_row-units)/120))::bigint from cumulative where entry=ref
$$;

create function crew_private.reconcile(c uuid, p jsonb, today date) returns void
language plpgsql set search_path = '' as $$
declare
  ref text := p->>'entryId';
  batch_id text := p->>'batchId';
  original text := p->>'reversalOf';
  paid_on date := crew_private.work_day(p->>'day');
  qty integer := (p->>'minutes')::integer;
  value_cents bigint := (p->>'amount')::bigint;
  available integer;
  balance bigint;
  confirmed_minutes integer;
  confirmed_cents bigint;
begin
  select minutes into available from crew_private.entries where company=c and id=ref and batch=batch_id and status='approved';
  if not found or paid_on>today then raise exception 'Check the payment date and frozen entry'; end if;
  if original is not null then
    if not exists(select from crew_private.payments where company=c and id=original and entry=ref and batch=batch_id
        and minutes=qty and amount=value_cents and reversal is null and paid<=paid_on and run=trim(p->>'run')) then raise exception 'Reversal must match the original payment'; end if;
  else
    select coalesce(sum(case when reversal is null then minutes else -minutes end),0),
      coalesce(sum(case when reversal is null then amount else -amount end),0)
      into confirmed_minutes,confirmed_cents from crew_private.payments where company=c and entry=ref;
    available := available-confirmed_minutes;
    balance := crew_private.gross_cents(c,batch_id,ref)-confirmed_cents;
    if (qty=available and value_cents=balance or qty<available and value_cents<balance) is not true then
      raise exception 'Payment must match outstanding minutes and gross wages';
    end if;
  end if;
  insert into crew_private.payments(company,id,batch,entry,minutes,amount,paid,evidence,run,reversal,actor)
    values(c,p->>'id',batch_id,ref,qty,value_cents,paid_on,trim(p->>'reference'),trim(p->>'run'),original,auth.uid());
end;
$$;

create function crew_private.change(a crew_private.access, cmd jsonb) returns void
language plpgsql set search_path = '' as $$
declare
  c uuid := a.company;
  kind text := cmd->>'type';
  g jsonb := cmd->'grant';
  jobs text[];
  person_id text := cmd->>'personId';
  employee_id text := trim(cmd->>'employeeId');
  team_id text := cmd->>'teamId';
  today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if kind='save' then
    perform crew_private.save_shifts(a,cmd,today);
  elsif kind='transition' then
    perform crew_private.transition(a,cmd,today);
  elsif kind='grant' and a.privilege='owner' then
    jobs := array(select jsonb_array_elements_text(g->'jobIds'));
    if not exists(select from public.company_members where company_id=c and user_id=(g->>'userId')::uuid and role<>'owner')
      or exists(select from unnest(jobs) j where not exists(select from public.records where company_id=c and collection='jobs' and id=j))
      then raise exception 'Choose a current member and valid jobs'; end if;
    delete from crew_private.access where company=c and member=(g->>'userId')::uuid;
    if (g->>'role') is distinct from 'none' then
      insert into crew_private.access values(c,(g->>'userId')::uuid,g->>'role',jobs,(g->>'shop')::boolean);
    end if;
  elsif a.privilege not in ('owner','payroll') then
    raise exception 'Payroll access required';
  elsif kind='link' then
    if team_id is null then raise exception 'Specify a team link'; end if;
    perform crew_private.employee(c,person_id);
    delete from crew_private.links where company=c and person=person_id;
    if team_id<>'' then
      if not exists(select from public.records where company_id=c and collection='team' and id=team_id) then raise exception 'Choose a team member'; end if;
      insert into crew_private.links values(c,person_id,team_id);
    end if;
  elsif kind='map' then
    if employee_id is null then raise exception 'Specify an employee mapping'; end if;
    perform crew_private.employee(c,person_id);
    delete from crew_private.mappings where company=c and person=person_id;
    if employee_id<>'' then insert into crew_private.mappings values(c,person_id,employee_id); end if;
  elsif kind='rate' then
    person_id := cmd#>>'{rate,personId}';
    perform crew_private.employee(c,person_id);
    insert into crew_private.rates values(c,person_id,crew_private.work_day(cmd#>>'{rate,day}'),(cmd#>>'{rate,cents}')::integer)
      on conflict (company,person,effective) do update set cents=excluded.cents;
    update crew_private.entries set status='submitted',snapshot=null,updated=now(),actor=a.member
      where company=c and person=person_id and batch is null and status='approved'
        and snapshot is distinct from crew_private.rate_on(c,person,day);
  elsif kind='batch' then
    perform crew_private.prepare(c,cmd->'batch',today);
  elsif kind='void' then
    update crew_private.batches set void=true where company=c and id=cmd->>'batchId' and not void
      and not exists(select from crew_private.payments where company=c and batch=cmd->>'batchId');
    if not found then raise exception 'Only an unused worksheet can be voided'; end if;
    update crew_private.entries set batch=null where company=c and batch=cmd->>'batchId';
    update crew_private.entries set status='submitted',snapshot=null,updated=now(),actor=a.member
      where company=c and batch is null and status='approved' and snapshot is distinct from crew_private.rate_on(c,person,day);
  elsif kind='payment' then
    perform crew_private.reconcile(c,cmd->'payment',today);
  else
    raise exception 'Unknown Crew command';
  end if;
end;
$$;

create function public.crew(p_company uuid, p_command jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a crew_private.access;
  actor_id uuid := auth.uid();
  request text := p_command->>'requestId';
  prior jsonb;
  current_revision bigint;
begin
  if auth.jwt()->>'client_id' is not null or not exists (
    select from auth.sessions where user_id=actor_id and id::text=auth.jwt()->>'session_id'
  ) then raise exception 'Sign in to BuildTrack to use Crew'; end if;

  if coalesce(p_command->>'type','') not in ('read','plans') then
    if not public.is_company_member(p_company) then raise exception 'Crew access required'; end if;
    perform pg_advisory_xact_lock(hashtextextended('crew:'||p_company::text,0));
  end if;
  select m.company_id,m.user_id,case when m.role='owner' then 'owner' else g.privilege end,
    coalesce(g.jobs,'{}'),m.role='owner' or g.privilege='payroll' or g.shop into a
    from public.company_members m left join crew_private.access g on g.company=m.company_id and g.member=m.user_id
    where m.company_id=p_company and m.user_id=actor_id;
  if p_command->>'type'='plans' then
    if a.privilege is null then return '[]'; end if;
    return crew_private.visible_entries(a,true);
  end if;
  if a.privilege is null then raise exception 'Crew access required'; end if;
  if p_command->>'type'='read' then return crew_private.state(a); end if;

  select command into prior from crew_private.requests where company=p_company and actor=actor_id and request_id=request;
  if found then
    if prior<>p_command then raise exception 'Request ID already used'; end if;
    return crew_private.state(a);
  end if;
  select coalesce(max(revision),0) into current_revision from crew_private.requests where company=p_company;
  if (p_command->>'revision')::bigint is distinct from current_revision then raise exception 'Crew changed. Refresh and try again.'; end if;
  if request is null or length(request) not between 1 and 128 or octet_length(p_command::text)>5000000 then
    raise exception 'Invalid Crew request';
  end if;
  perform crew_private.change(a,p_command);
  insert into crew_private.requests values(p_company,current_revision+1,actor_id,request,p_command,now());
  return crew_private.state(a);
end;
$$;

revoke all on all tables in schema crew_private from public, anon, authenticated, service_role;
revoke all on all functions in schema crew_private from public, anon, authenticated, service_role;
revoke all on function public.crew(uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.crew(uuid,jsonb) to authenticated;
