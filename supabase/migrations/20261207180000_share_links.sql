-- Revocable Live Share Links & In-Browser Signing (/share/:token).
--
-- Lets a company share a Sent Packet, Invoice (with live progress payments & balance due), or
-- Proposal / Change Order via a capability link without creating customer accounts or using any
-- Supabase secret key.
--
-- Security model:
--   - Only the SHA-256 hex digest of the raw token is stored (`token_hash`).
--   - Direct table access is restricted strictly to authenticated company members via RLS.
--   - `anon` has ZERO direct privileges on `share_links` or `records`.
--   - Unauthenticated viewers interact exclusively through two tightly scoped `SECURITY DEFINER`
--     RPCs (`read_share_link` and `sign_share_link`) that validate the token hash, enforce expiry
--     and revocation, project only customer-safe fields, and never leak internal notes, costs,
--     margins, or other companies' data.
--
-- Additive: no existing tables or columns are modified.

create table public.share_links (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references public.companies(id) on delete cascade,
  token_hash      text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  target_kind     text not null check (target_kind in ('package', 'invoice', 'budget')),
  target_id       text not null check (length(trim(target_id)) > 0 and length(target_id) <= 128),
  job_id          text not null default '',
  title           text not null default '',
  recipient_name  text not null default '',
  recipient_email text not null default '',
  allow_sign      boolean not null default false,
  payload         jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  signed_at       timestamptz,
  signed_by       text,
  signature_data  jsonb,
  expires_at      timestamptz,
  revoked_at      timestamptz,
  created_by      uuid default auth.uid() references auth.users(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index share_links_company_target_idx
  on public.share_links (company_id, target_kind, target_id, created_at desc);

alter table public.share_links enable row level security;

revoke all on table public.share_links from public, anon, authenticated;
grant select, insert, update, delete on table public.share_links to authenticated;

create policy "Company members can read share links" on public.share_links
  for select to authenticated
  using (public.is_company_member(company_id));

create policy "Company members can create share links" on public.share_links
  for insert to authenticated
  with check (public.is_company_member(company_id));

create policy "Company members can update share links" on public.share_links
  for update to authenticated
  using (public.is_company_member(company_id))
  with check (public.is_company_member(company_id));

create policy "Company members can delete share links" on public.share_links
  for delete to authenticated
  using (public.is_company_member(company_id));

-- Reads a share link by its SHA-256 token hash. Returns null when invalid, missing, revoked, or
-- expired. Never exposes company_id, token_hash, created_by, recipient_email, internal payment
-- notes, costs, margins, or unrelated records.
create function public.read_share_link(p_token_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_link public.share_links%rowtype;
  v_live_payments jsonb := '[]'::jsonb;
  v_live_status text := null;
  v_budget_id text := null;
  v_budget_signed_by text := null;
  v_budget_signed_at text := null;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  select * into v_link
  from public.share_links
  where token_hash = p_token_hash
    and revoked_at is null
    and (expires_at is null or expires_at > now());

  if not found then
    return null;
  end if;

  if v_link.target_kind = 'invoice' then
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', r.id,
          'date', coalesce(r.data->>'date', ''),
          'amount', coalesce((r.data->>'amount')::numeric, 0),
          'method', coalesce(r.data->>'method', ''),
          'reference', coalesce(r.data->>'reference', '')
        )
        order by coalesce(r.data->>'date', '') asc, r.id asc
      ),
      '[]'::jsonb
    )
    into v_live_payments
    from public.records r
    where r.company_id = v_link.company_id
      and r.collection = 'payments'
      and r.data->>'invoiceId' = v_link.target_id;

    select r.data->>'status'
    into v_live_status
    from public.records r
    where r.company_id = v_link.company_id
      and r.collection = 'invoices'
      and r.id = v_link.target_id;
  elsif v_link.target_kind = 'budget'
     or (v_link.target_kind = 'package' and nullif(v_link.payload->>'budgetId', '') is not null) then
    v_budget_id := case
      when v_link.target_kind = 'budget' then v_link.target_id
      else nullif(v_link.payload->>'budgetId', '')
    end;

    select
      r.data->>'status',
      coalesce(nullif(r.data->>'signedBy', ''), nullif(r.data->'approval'->>'signedBy', '')),
      coalesce(nullif(r.data->>'signedAt', ''), nullif(r.data->'approval'->>'date', ''))
    into v_live_status, v_budget_signed_by, v_budget_signed_at
    from public.records r
    where r.company_id = v_link.company_id
      and r.collection = 'budgets'
      and r.id = v_budget_id;
  end if;

  return jsonb_build_object(
    'id', v_link.id,
    'targetKind', v_link.target_kind,
    'targetId', v_link.target_id,
    'title', v_link.title,
    'recipientName', v_link.recipient_name,
    'allowSign', v_link.allow_sign,
    'payload', v_link.payload,
    'livePayments', v_live_payments,
    'liveStatus', v_live_status,
    'signedAt', coalesce(to_jsonb(v_link.signed_at), to_jsonb(v_budget_signed_at)),
    'signedBy', coalesce(v_link.signed_by, v_budget_signed_by),
    'signatureData', v_link.signature_data,
    'createdAt', v_link.created_at,
    'expiresAt', v_link.expires_at
  );
end;
$$;

-- Signs a share link once and, when it targets a Draft or Sent budget (directly or via a sent
-- packet's payload.budgetId), marks that budget Approved in public.records so the team sees the
-- approval immediately.
create function public.sign_share_link(
  p_token_hash text,
  p_signer_name text,
  p_signature jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_link public.share_links%rowtype;
  v_signer text := trim(coalesce(p_signer_name, ''));
  v_now timestamptz := now();
  v_signed_date text := to_char(v_now at time zone 'UTC', 'YYYY-MM-DD');
  v_signed_iso text := to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  v_budget_id text := null;
  v_budget_status text := null;
  v_approved_budget_id text := null;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid share token';
  end if;
  if length(v_signer) < 1 or length(v_signer) > 200 then
    raise exception 'Signer name must be between 1 and 200 characters';
  end if;
  if p_signature is null or jsonb_typeof(p_signature) <> 'object' then
    raise exception 'Signature must be a JSON object';
  end if;
  if octet_length(p_signature::text) > 200000 then
    raise exception 'Signature data exceeds maximum allowed size';
  end if;

  select * into v_link
  from public.share_links
  where token_hash = p_token_hash
  for update;

  if not found
     or v_link.revoked_at is not null
     or (v_link.expires_at is not null and v_link.expires_at <= v_now) then
    raise exception 'Share link not found, revoked, or expired';
  end if;

  if not v_link.allow_sign then
    raise exception 'This share link does not allow signing';
  end if;

  if v_link.signed_at is not null then
    raise exception 'This document has already been signed';
  end if;

  update public.share_links
  set signed_at = v_now,
      signed_by = v_signer,
      signature_data = p_signature,
      updated_at = v_now
  where id = v_link.id;

  v_budget_id := case
    when v_link.target_kind = 'budget' then v_link.target_id
    when v_link.target_kind = 'package' then nullif(v_link.payload->>'budgetId', '')
    else null
  end;

  if v_budget_id is not null then
    select r.data->>'status'
    into v_budget_status
    from public.records r
    where r.company_id = v_link.company_id
      and r.collection = 'budgets'
      and r.id = v_budget_id
    for update;

    if found and v_budget_status in ('Draft', 'Sent') then
      perform set_config(
        'buildtrack.change',
        jsonb_build_object(
          'id', 'share-' || v_link.id::text,
          'description', 'Approved via live share link by ' || v_signer
        )::text,
        true
      );

      update public.records
      set data = data || jsonb_build_object(
            'status', 'Approved',
            'signedBy', v_signer,
            'signedAt', v_signed_date,
            'updated', v_signed_iso,
            'approval', jsonb_build_object('signedBy', v_signer, 'date', v_signed_date),
            'statusDates', coalesce(data->'statusDates', '{}'::jsonb) || jsonb_build_object('Approved', v_signed_date || 'T12:00:00')
          ),
          updated_at = v_now
      where company_id = v_link.company_id
        and collection = 'budgets'
        and id = v_budget_id;

      perform set_config('buildtrack.change', '', true);
      v_approved_budget_id := v_budget_id;
    end if;
  end if;

  return jsonb_build_object(
    'signedAt', v_now,
    'signedBy', v_signer,
    'approvedBudgetId', v_approved_budget_id
  );
end;
$$;

revoke all on function public.read_share_link(text) from public, anon, authenticated;
revoke all on function public.sign_share_link(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.read_share_link(text) to anon, authenticated;
grant execute on function public.sign_share_link(text, text, jsonb) to anon, authenticated;
