-- Apply in one transaction during the coordinated write freeze. Preserve original history.
lock table public.records in access exclusive mode;
alter table public.records disable trigger records_history;
do $$
declare r record; target text; source text; lhs text; rhs text; kind text; new_id text;
begin
 for r in select * from public.records where collection in ('jobLinks','projectLinks','memberships') loop
   select * into source,lhs,rhs,kind from (values
     ('jobs','jobId','partyId','jobs.participant'),
     ('projects','projectId','partyId','projects.participant'),
     ('people','personId','accountId','contacts.membership')
   ) as defs(src,l,rhs_key,k) where src=case r.collection when 'jobLinks' then 'jobs' when 'projectLinks' then 'projects' else 'people' end;
   select collection into strict target from public.records
     where company_id=r.company_id and id=r.data->>rhs and (collection='accounts' or (rhs='partyId' and collection='people'));
   if r.data->>'id' is distinct from r.id or not exists
      (select from public.records where company_id=r.company_id and collection=source and id=r.data->>lhs)
      then raise exception 'Invalid relationship source in %',r.collection; end if;
   new_id := r.collection || ':' || r.id;
   update public.records set collection='links',id=new_id,data=jsonb_build_object(
     'id',new_id,'type',kind,'from',jsonb_build_object('collection',source,'id',r.data->>lhs),
     'to',jsonb_build_object('collection',target,'id',r.data->>rhs),
     'properties',r.data-'id'-lhs-rhs)
   where company_id=r.company_id and collection=r.collection and id=r.id;
 end loop;
end $$;
alter table public.records enable trigger records_history;
alter table public.records add constraint no_legacy_junctions check (collection not in ('jobLinks','projectLinks','memberships'));

-- Keep existing change history and undo in the same domain vocabulary across the cutover.
create function public.link_history_projection() returns trigger language plpgsql set search_path='' as $$
declare k text; lhs text; rhs text; v jsonb; result jsonb;
begin
 k := split_part(new.record_id,':',1);
 if k not in ('jobLinks','projectLinks','memberships') then return new; end if;
 new.collection := k;
 new.record_id := substr(new.record_id,length(k)+2);
 lhs := case k when 'jobLinks' then 'jobId' when 'projectLinks' then 'projectId' else 'personId' end;
 rhs := case k when 'memberships' then 'accountId' else 'partyId' end;
 for i in 1..2 loop
   v := case i when 1 then new.before else new.after end;
   if v is null then continue; end if;
   result := (v->'properties') || jsonb_build_object('id',new.record_id,lhs,v#>>'{from,id}',rhs,v#>>'{to,id}');
   if i=1 then new.before:=result; else new.after:=result; end if;
 end loop;
 return new;
end $$;
revoke all on function public.link_history_projection() from public,anon,authenticated;
create trigger project_link_history before insert on public.record_history for each row when (new.collection='links') execute function public.link_history_projection();

-- Reject invalid links even if a caller bypasses the app. Keep disabled modules' rows intact.
alter table public.records add constraint valid_link_shape check (collection <> 'links' or (
  data->>'id'=id and jsonb_typeof(data->'from')='object' and jsonb_typeof(data->'to')='object'
  and data->'from' <> data->'to'
  and case data->>'type'
    when 'jobs.participant' then id like 'jobLinks:%' and data#>>'{from,collection}'='jobs' and data#>>'{to,collection}' in ('accounts','people') and trim(data#>>'{properties,role}')<>''
    when 'projects.participant' then id like 'projectLinks:%' and data#>>'{from,collection}'='projects' and data#>>'{to,collection}' in ('accounts','people') and trim(data#>>'{properties,role}')<>''
    when 'contacts.membership' then id like 'memberships:%' and data#>>'{from,collection}'='people' and data#>>'{to,collection}'='accounts'
    when 'related' then left(id,1)='['
    else false end
) is true);

create function public.validate_link_targets() returns trigger language plpgsql set search_path='' as $$
declare endpoint jsonb;
begin
 if not exists(select from public.records where company_id=new.company_id and collection='links' and id=new.id and data=new.data) then return null; end if;
 foreach endpoint in array array[new.data->'from',new.data->'to'] loop
   perform 1 from public.records where company_id=new.company_id and collection=case when endpoint->>'collection' in ('jobLinks','projectLinks','memberships') then 'links' else endpoint->>'collection' end and id=case when endpoint->>'collection' in ('jobLinks','projectLinks','memberships') then (endpoint->>'collection')||':'||(endpoint->>'id') else endpoint->>'id' end and collection not like '$%' for key share;
   if not found then raise exception 'Unavailable link endpoint'; end if;
 end loop;
 return null;
end $$;
revoke all on function public.validate_link_targets() from public,anon,authenticated;
create constraint trigger validate_link_targets after insert or update on public.records
deferrable initially deferred for each row when (new.collection='links') execute function public.validate_link_targets();

create policy "Owner creates informal links" on public.records as restrictive for insert to authenticated
with check (collection <> 'links' or data->>'type' <> 'related' or exists (
 select from public.company_members m where m.company_id=records.company_id and m.user_id=auth.uid() and m.role='owner'
));
create policy "Owner edits informal links" on public.records as restrictive for update to authenticated
using (collection <> 'links' or data->>'type' <> 'related' or exists (
 select from public.company_members m where m.company_id=records.company_id and m.user_id=auth.uid() and m.role='owner'
));

-- A deleted endpoint removes its informal associations. Switching off a module deletes nothing.
create function public.unlink_deleted_record() returns trigger language plpgsql security definer set search_path='' as $$
declare ref jsonb;
begin
 if old.collection='links' and old.data->>'type'='related' then return null; end if;
 if old.collection='links' then
   ref:=jsonb_build_object('collection',split_part(old.id,':',1),'id',substr(old.id,strpos(old.id,':')+1));
 else
   ref:=jsonb_build_object('collection',old.collection,'id',old.id);
 end if;
 delete from public.records where company_id=old.company_id and collection='links' and data->>'type'='related'
   and (data->'from'=ref or data->'to'=ref);
 return null;
end $$;
revoke all on function public.unlink_deleted_record() from public,anon,authenticated;
create trigger unlink_deleted_record after delete on public.records for each row execute function public.unlink_deleted_record();
create policy "Owner unlinks records" on public.records as restrictive for delete to authenticated
using (collection <> 'links' or data->>'type' <> 'related' or exists (
 select from public.company_members m where m.company_id=records.company_id and m.user_id=auth.uid() and m.role='owner'
));

-- Stale clients must reload before saving a snapshot with the old collections.
alter function public.save_records(uuid,jsonb,jsonb,jsonb) rename to save_records_v2;
notify pgrst, 'reload schema';
