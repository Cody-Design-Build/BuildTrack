-- Members can read the workspace identity. Only the company owner can change it.
create policy "Owners insert workspace branding" on public.records as restrictive
  for insert to authenticated
  with check (collection <> '$meta' or id <> 'workspaceBrand' or exists (
    select 1 from public.company_members m
    where m.company_id = records.company_id and m.user_id = auth.uid() and m.role = 'owner'
  ));

create policy "Owners update workspace branding" on public.records as restrictive
  for update to authenticated
  using (collection <> '$meta' or id <> 'workspaceBrand' or exists (
    select 1 from public.company_members m
    where m.company_id = records.company_id and m.user_id = auth.uid() and m.role = 'owner'
  ))
  with check (collection <> '$meta' or id <> 'workspaceBrand' or exists (
    select 1 from public.company_members m
    where m.company_id = records.company_id and m.user_id = auth.uid() and m.role = 'owner'
  ));

create policy "Owners delete workspace branding" on public.records as restrictive
  for delete to authenticated
  using (collection <> '$meta' or id <> 'workspaceBrand' or exists (
    select 1 from public.company_members m
    where m.company_id = records.company_id and m.user_id = auth.uid() and m.role = 'owner'
  ));
