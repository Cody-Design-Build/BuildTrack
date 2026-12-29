-- Per-user mail metadata sync state across a person's own computers (Local Companion installs).
--
-- Stores only lightweight non-content mail metadata per (company, user):
--   rule              deterministic local mail rules (ignore / keep / auto_link)
--   thread_link       explicit links from a mail threadId to a BuildTrack record
--   triage_watermark  per-thread ignored / triaged watermark state
--
-- Never stores raw email bodies, subjects, snippets, or attachments.
-- Strictly private to the signed-in user within their company: even company owners and admins
-- cannot read, insert, update, or delete another member's rows.
--
-- Additive: nothing else changes.

create table public.user_mail_state (
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind       text not null check (kind in ('rule', 'thread_link', 'triage_watermark')),
  item_id    text not null check (length(trim(item_id)) > 0 and length(item_id) <= 512),
  payload    jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (company_id, user_id, kind, item_id)
);

create index user_mail_state_updated_idx
  on public.user_mail_state (company_id, user_id, updated_at desc);

alter table public.user_mail_state enable row level security;

revoke all on table public.user_mail_state from public, anon, authenticated;
grant select, insert, update, delete on table public.user_mail_state to authenticated;

create policy "Users can read their own mail state" on public.user_mail_state
  for select to authenticated
  using (user_id = auth.uid() and public.is_company_member(company_id));

create policy "Users can insert their own mail state" on public.user_mail_state
  for insert to authenticated
  with check (user_id = auth.uid() and public.is_company_member(company_id));

create policy "Users can update their own mail state" on public.user_mail_state
  for update to authenticated
  using (user_id = auth.uid() and public.is_company_member(company_id))
  with check (user_id = auth.uid() and public.is_company_member(company_id));

create policy "Users can delete their own mail state" on public.user_mail_state
  for delete to authenticated
  using (user_id = auth.uid() and public.is_company_member(company_id));
