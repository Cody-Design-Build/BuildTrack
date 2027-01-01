-- Existing accounts are populated by the next successful accounts/get import.
alter table plaid_private.accounts
  add column display_name text,
  add column last_four text check (last_four ~ '^[0-9]{4}$');
