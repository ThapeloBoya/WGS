-- Minimal migration for existing Garden Payment Book databases.
-- Run this in the Supabase SQL Editor (safe to re-run).
-- Adds/extends monthly balances to support Main Account + Savings Pocket.

create table if not exists public.monthly_balances (
  id uuid primary key default gen_random_uuid(),
  payment_month integer not null check (payment_month between 1 and 12),
  payment_year integer not null check (payment_year between 2000 and 2100),
  amount numeric(12,2) check (amount >= 0),
  savings_amount numeric(12,2) check (savings_amount >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint monthly_balances_month_year_unique unique (payment_month, payment_year)
);

-- For databases that already ran the earlier single-balance migration.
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

alter table public.monthly_balances enable row level security;

drop policy if exists "monthly_balances_public_read" on public.monthly_balances;
create policy "monthly_balances_public_read"
on public.monthly_balances
for select
to anon
using (true);

grant select on public.monthly_balances to anon;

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
as $$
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
$$;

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
as $$
begin
  return query
  select
    r.payment_month,
    r.payment_year,
    r.amount,
    r.updated_at
  from public.set_monthly_account_balance(p_month, p_year, 'main', p_amount, p_access_code) r;
end;
$$;

grant execute on function public.set_monthly_balance(integer, integer, numeric, text) to anon;
