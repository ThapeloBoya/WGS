-- Garden Payment Book - Supabase setup
-- Run this in the Supabase SQL Editor on a new project.
--
-- This version is intentionally simple (no Supabase Auth / no user accounts).
-- Access control approach:
--   - Anyone with the anon key can READ customers and payment records (so the
--     Vercel link opens directly to the book).
--   - Direct table writes (insert/update/delete) are blocked for anon users by RLS.
--   - All writes go through SECURITY DEFINER RPC functions that require a shared
--     "book code" (access code). The code is stored as a SHA-256 hash in a private
--     app_settings table that anon users cannot read.
--   - The frontend stores the code locally on the device after it is entered once.
--
-- IMPORTANT:
-- - Never expose the Supabase service_role key in frontend code.
-- - Change the default book code before using the app (see bottom of file).

begin;

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Updated-at trigger helper
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Private settings (stores hashed access code). NOT readable by anon.
-- ---------------------------------------------------------------------------
create table if not exists public.app_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

revoke all on table public.app_settings from anon;
revoke all on table public.app_settings from authenticated;

-- ---------------------------------------------------------------------------
-- Customers
-- ---------------------------------------------------------------------------
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customers_full_name_length check (char_length(trim(full_name)) >= 2)
);

create index if not exists customers_is_active_idx on public.customers (is_active);
create index if not exists customers_full_name_idx on public.customers (full_name);

drop trigger if exists set_customers_updated_at on public.customers;
create trigger set_customers_updated_at
before update on public.customers
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Monthly payments
-- ---------------------------------------------------------------------------
create table if not exists public.monthly_payments (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete restrict,
  payment_month integer not null check (payment_month between 1 and 12),
  payment_year integer not null check (payment_year between 2000 and 2100),
  is_paid boolean not null default false,
  paid_at timestamptz null,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint monthly_payments_customer_month_year_unique unique (customer_id, payment_month, payment_year)
);

create index if not exists monthly_payments_month_year_idx
  on public.monthly_payments (payment_year, payment_month);
create index if not exists monthly_payments_customer_idx
  on public.monthly_payments (customer_id);

drop trigger if exists set_monthly_payments_updated_at on public.monthly_payments;
create trigger set_monthly_payments_updated_at
before update on public.monthly_payments
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Access code helpers
-- ---------------------------------------------------------------------------
create or replace function public.verify_book_code(p_access_code text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  stored_hash text;
begin
  if p_access_code is null or length(trim(p_access_code)) = 0 then
    return false;
  end if;

  select value into stored_hash
  from public.app_settings
  where key = 'book_access_code_hash';

  if stored_hash is null then
    return false;
  end if;

  return stored_hash = encode(extensions.digest(trim(p_access_code), 'sha256'), 'hex');
end;
$$;

create or replace function public.require_book_code(p_access_code text)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.verify_book_code(p_access_code) then
    raise exception 'Invalid book code';
  end if;
end;
$$;

revoke all on function public.verify_book_code(text) from public;
revoke all on function public.require_book_code(text) from public;
grant execute on function public.verify_book_code(text) to anon;
grant execute on function public.require_book_code(text) to anon;

-- ---------------------------------------------------------------------------
-- RPC: verify code (used by UI to check/save code)
-- ---------------------------------------------------------------------------
create or replace function public.check_book_code(p_access_code text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.verify_book_code(p_access_code);
$$;

grant execute on function public.check_book_code(text) to anon;

-- ---------------------------------------------------------------------------
-- RPC: ensure monthly records exist (safe for concurrent calls)
-- ---------------------------------------------------------------------------
-- This function only creates missing UNPAID rows for active customers.
-- It does not modify existing records, so it is safe to allow without the book code.
-- This keeps the "open link and see the month" experience working.
create or replace function public.ensure_monthly_payment_records(
  p_month integer,
  p_year integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_month < 1 or p_month > 12 then
    raise exception 'Invalid month';
  end if;
  if p_year < 2000 or p_year > 2100 then
    raise exception 'Invalid year';
  end if;

  insert into public.monthly_payments (customer_id, payment_month, payment_year, is_paid)
  select c.id, p_month, p_year, false
  from public.customers c
  where c.is_active = true
  on conflict (customer_id, payment_month, payment_year) do nothing;
end;
$$;

grant execute on function public.ensure_monthly_payment_records(integer, integer) to anon;

-- ---------------------------------------------------------------------------
-- RPC: set payment status
-- ---------------------------------------------------------------------------
create or replace function public.set_payment_status(
  p_payment_id uuid,
  p_is_paid boolean,
  p_access_code text
)
returns table (
  id uuid,
  customer_id uuid,
  payment_month integer,
  payment_year integer,
  is_paid boolean,
  paid_at timestamptz,
  updated_at timestamptz,
  customer_name text,
  customer_is_active boolean
)
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_book_code(p_access_code);

  return query
  update public.monthly_payments mp
  set
    is_paid = p_is_paid,
    paid_at = case when p_is_paid then now() else null end,
    updated_at = now()
  where mp.id = p_payment_id
  returning
    mp.id,
    mp.customer_id,
    mp.payment_month,
    mp.payment_year,
    mp.is_paid,
    mp.paid_at,
    mp.updated_at,
    (select c.full_name from public.customers c where c.id = mp.customer_id),
    (select c.is_active from public.customers c where c.id = mp.customer_id);
end;
$$;

grant execute on function public.set_payment_status(uuid, boolean, text) to anon;

-- ---------------------------------------------------------------------------
-- RPC: customer management
-- ---------------------------------------------------------------------------
create or replace function public.add_customer(
  p_full_name text,
  p_access_code text
)
returns table (
  id uuid,
  full_name text,
  is_active boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  perform public.require_book_code(p_access_code);
  v_name := trim(p_full_name);

  if v_name is null or char_length(v_name) < 2 then
    raise exception 'Customer name is too short';
  end if;

  return query
  insert into public.customers (full_name, is_active)
  values (v_name, true)
  returning customers.id, customers.full_name, customers.is_active, customers.created_at, customers.updated_at;
end;
$$;

grant execute on function public.add_customer(text, text) to anon;

create or replace function public.rename_customer(
  p_customer_id uuid,
  p_full_name text,
  p_access_code text
)
returns table (
  id uuid,
  full_name text,
  is_active boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  perform public.require_book_code(p_access_code);
  v_name := trim(p_full_name);

  if v_name is null or char_length(v_name) < 2 then
    raise exception 'Customer name is too short';
  end if;

  return query
  update public.customers c
  set full_name = v_name, updated_at = now()
  where c.id = p_customer_id
  returning c.id, c.full_name, c.is_active, c.created_at, c.updated_at;
end;
$$;

grant execute on function public.rename_customer(uuid, text, text) to anon;

create or replace function public.set_customer_active(
  p_customer_id uuid,
  p_is_active boolean,
  p_access_code text
)
returns table (
  id uuid,
  full_name text,
  is_active boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_book_code(p_access_code);

  return query
  update public.customers c
  set is_active = p_is_active, updated_at = now()
  where c.id = p_customer_id
  returning c.id, c.full_name, c.is_active, c.created_at, c.updated_at;
end;
$$;

grant execute on function public.set_customer_active(uuid, boolean, text) to anon;

create or replace function public.add_customer_to_month(
  p_customer_id uuid,
  p_month integer,
  p_year integer,
  p_access_code text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_book_code(p_access_code);

  insert into public.monthly_payments (customer_id, payment_month, payment_year, is_paid)
  values (p_customer_id, p_month, p_year, false)
  on conflict (customer_id, payment_month, payment_year) do nothing;
end;
$$;

grant execute on function public.add_customer_to_month(uuid, integer, integer, text) to anon;

-- ---------------------------------------------------------------------------
-- Monthly balances (manual, one per month)
-- Main account + Savings pocket are stored separately.
-- ---------------------------------------------------------------------------
create table if not exists public.monthly_balances (
  id uuid primary key default gen_random_uuid(),
  payment_month integer not null check (payment_month between 1 and 12),
  payment_year integer not null check (payment_year between 2000 and 2100),
  amount numeric(12,2) check (amount >= 0), -- main account
  savings_amount numeric(12,2) check (savings_amount >= 0), -- savings pocket
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint monthly_balances_month_year_unique unique (payment_month, payment_year)
);

-- Safe upgrades for existing databases.
alter table public.monthly_balances
  add column if not exists savings_amount numeric(12,2) check (savings_amount >= 0);
alter table public.monthly_balances
  alter column amount drop not null;

create index if not exists monthly_balances_month_year_idx
  on public.monthly_balances (payment_year, payment_month);

drop trigger if exists set_monthly_balances_updated_at on public.monthly_balances;
create trigger set_monthly_balances_updated_at
before update on public.monthly_balances
for each row execute function public.set_updated_at();

create or replace function public.set_monthly_account_balance(
  p_month integer,
  p_year integer,
  p_balance_type text,
  p_amount numeric,
  p_access_code text
)
returns table (
  payment_month integer,
  payment_year integer,
  amount numeric,
  savings_amount numeric,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $
#variable_conflict use_column
declare
  v_type text := lower(trim(coalesce(p_balance_type, '')));
begin
  perform public.require_book_code(p_access_code);

  if p_month < 1 or p_month > 12 then
    raise exception 'Invalid month';
  end if;
  if p_year < 2000 or p_year > 2100 then
    raise exception 'Invalid year';
  end if;
  if v_type not in ('main', 'savings') then
    raise exception 'Invalid balance type';
  end if;
  if p_amount is null or p_amount < 0 then
    raise exception 'Amount must be 0 or more';
  end if;
  if p_amount > 999999999.99 then
    raise exception 'Amount is too large';
  end if;

  return query
  insert into public.monthly_balances as mb (
    payment_month,
    payment_year,
    amount,
    savings_amount,
    updated_at
  )
  values (
    p_month,
    p_year,
    case when v_type = 'main' then round(p_amount, 2) else null end,
    case when v_type = 'savings' then round(p_amount, 2) else null end,
    now()
  )
  on conflict on constraint monthly_balances_month_year_unique
  do update set
    amount = case when v_type = 'main' then round(p_amount, 2) else mb.amount end,
    savings_amount = case when v_type = 'savings' then round(p_amount, 2) else mb.savings_amount end,
    updated_at = now()
  returning
    mb.payment_month,
    mb.payment_year,
    mb.amount,
    mb.savings_amount,
    mb.updated_at;
end;
$;

grant execute on function public.set_monthly_account_balance(integer, integer, text, numeric, text) to anon;

-- Backward-compatible wrapper (main account balance).
create or replace function public.set_monthly_balance(
  p_month integer,
  p_year integer,
  p_amount numeric,
  p_access_code text
)
returns table (
  payment_month integer,
  payment_year integer,
  amount numeric,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $
begin
  return query
  select
    r.payment_month,
    r.payment_year,
    r.amount,
    r.updated_at
  from public.set_monthly_account_balance(p_month, p_year, 'main', p_amount, p_access_code) r;
end;
$;

grant execute on function public.set_monthly_balance(integer, integer, numeric, text) to anon;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.app_settings enable row level security;
alter table public.customers enable row level security;
alter table public.monthly_payments enable row level security;
alter table public.monthly_balances enable row level security;

-- app_settings: no policies for anon/authenticated (private).

-- Public read access (the book is visible when the link is opened).
drop policy if exists "customers_public_read" on public.customers;
create policy "customers_public_read"
on public.customers
for select
to anon
using (true);

drop policy if exists "monthly_payments_public_read" on public.monthly_payments;
create policy "monthly_payments_public_read"
on public.monthly_payments
for select
to anon
using (true);

drop policy if exists "monthly_balances_public_read" on public.monthly_balances;
create policy "monthly_balances_public_read"
on public.monthly_balances
for select
to anon
using (true);

-- Explicit table grants (needed for anon reads). Writes stay blocked by RLS.
grant usage on schema public to anon;
grant select on public.customers to anon;
grant select on public.monthly_payments to anon;
grant select on public.monthly_balances to anon;

-- No direct write policies for anon.
-- All writes must go through the RPC functions above (SECURITY DEFINER).

commit;

-- ---------------------------------------------------------------------------
-- REQUIRED: set the shared book code
-- ---------------------------------------------------------------------------
-- Replace 'change-this-code' with your real shared code, then run this:
--
-- insert into public.app_settings (key, value)
-- values ('book_access_code_hash', encode(extensions.digest('change-this-code', 'sha256'), 'hex'))
-- on conflict (key) do update set value = excluded.value, updated_at = now();
--
-- Share the code only with people who should be allowed to mark payments / manage customers.
-- The code is not a user account; it is a simple shared lock for this payment book.
