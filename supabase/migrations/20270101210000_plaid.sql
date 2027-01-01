-- Only an installation-specific importer login gets access. No Data API routes.
create schema plaid_private;
revoke all on schema plaid_private from public, anon, authenticated, service_role;

create table plaid_private.feeds (
  company_id uuid not null references public.companies(id) on delete restrict,
  environment text not null check (environment in ('sandbox','production')),
  name text not null check (btrim(name) <> ''),
  item_id text,
  cursor text,
  revision bigint not null default 0,
  last_success timestamptz,
  error text check (error = 'SYNC_FAILED'),
  complete boolean not null default false,
  primary key (company_id, environment, name),
  unique (company_id, environment, item_id)
);

create table plaid_private.accounts (
  company_id uuid not null,
  environment text not null,
  name text not null,
  account_id text not null,
  active boolean not null,
  primary key (company_id, environment, name, account_id),
  foreign key (company_id, environment, name) references plaid_private.feeds
);

create table plaid_private.transactions (
  company_id uuid not null,
  environment text not null,
  name text not null,
  transaction_id text not null,
  account_id text not null,
  posted_on date not null,
  pending boolean not null,
  removed boolean not null default false,
  amount numeric not null,
  currency text,
  details jsonb not null,
  primary key (company_id, environment, name, transaction_id),
  foreign key (company_id, environment, name, account_id) references plaid_private.accounts
);
create index plaid_account_activity on plaid_private.transactions
  (company_id, environment, name, account_id, posted_on desc);

revoke all on all tables in schema plaid_private from public, anon, authenticated, service_role;
-- Derive scope from the database principal, never a client-set session variable.
do $$
declare
  relation text;
begin
  foreach relation in array array['feeds','accounts','transactions'] loop
    execute format('alter table plaid_private.%I enable row level security', relation);
    execute format($policy$
      create policy importer on plaid_private.%I for all
      using (current_user::text = 'plaid_' || environment || '_' || company_id::text)
      with check (current_user::text = 'plaid_' || environment || '_' || company_id::text)
    $policy$, relation);
  end loop;
end $$;
