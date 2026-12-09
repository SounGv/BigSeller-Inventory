-- Tables the BigSeller Inventory sync scripts write to in Supabase (dual-write, Sheets stays the source of truth).
-- Rebuilt on 2026-12-09 from the row shapes in src/services/*-service.ts, because the original project was deleted
-- (free-tier storage limit, 2026-11-09) and the repo had no schema file. NOT YET RUN anywhere.
--
-- Rules followed:
--  * Column names are exactly the snake_case keys the services send; every ON CONFLICT key the code uses is a UNIQUE
--    constraint here (best_sellers, sales_summary, order_funnel_summary, cancelled_after_pack, operator_wave_ranking_daily,
--    warehouse_stock_count_kpi). pending_order_demand, offline_lock, warehouse_backlog and operator_wave_ranking are
--    rewritten wholesale (replaceAll), so they have no key.
--  * Timestamps the scripts take from BigSeller as text (order_time, cancel_time, bigseller_*_at, week_range) are kept as
--    text: the services pass BigSeller's own strings and a timestamptz column would reject unexpected formats.
--  * Row Level Security is switched on with NO read policy: the sync scripts use the service-role key, which bypasses
--    RLS. Add a SELECT policy per table only when the dashboard that reads it is decided, instead of opening business
--    data to the anon key by default.
--  * Not covered: manual-checklist columns the Ops Console may add to cancelled_after_pack, and the `staff` table the
--    ranking comments mention. Their shape is not in this repo.

create table if not exists public.sales_summary (
  id bigint generated always as identity primary key,
  date date not null,
  channel_group text not null,
  sales_count numeric,
  effective_sales_amount numeric,
  sales_volume_count numeric,
  effective_sales_quantity numeric,
  sku_count numeric,
  refunds_count numeric,
  refunds_volume_count numeric,
  efficients_orders numeric,
  is_provisional boolean not null default false,
  source_url text,
  synced_at timestamptz,
  unique (date, channel_group)
);

create table if not exists public.best_sellers (
  id bigint generated always as identity primary key,
  date date not null,
  sku text not null,
  product_title text,
  sales_amount numeric,
  sales_volume numeric,
  effective_sales_amount numeric,
  effective_sales_volume numeric,
  cancels_amount numeric,
  cancels_orders numeric,
  "rank" integer,
  is_provisional boolean not null default false,
  source_url text,
  synced_at timestamptz,
  unique (date, sku)
);

create table if not exists public.order_funnel_summary (
  id bigint generated always as identity primary key,
  date date not null unique,
  orders_created_count integer,
  orders_cancelled_count integer,
  cancel_rate_pct numeric,
  is_provisional boolean not null default false,
  source_url text,
  synced_at timestamptz
);

create table if not exists public.cancelled_after_pack (
  id bigint generated always as identity primary key,
  order_no text not null unique,
  cancel_time text,
  status_before_cancel text,
  status_before_cancel_label text,
  cancel_reason text,
  source_url text,
  label_printed boolean,
  stock_not_deducted boolean,
  updated_at timestamptz
);

create table if not exists public.operator_wave_ranking (
  id bigint generated always as identity primary key,
  rank_type text,
  employee text,
  package_num numeric,
  sku_num numeric,
  source_url text,
  synced_at timestamptz
);

create table if not exists public.operator_wave_ranking_daily (
  id bigint generated always as identity primary key,
  date date not null,
  rank_type text not null,
  employee text not null,
  package_num numeric,
  sku_num numeric,
  source_url text,
  synced_at timestamptz,
  unique (date, rank_type, employee)
);

create table if not exists public.pending_order_demand (
  id bigint generated always as identity primary key,
  sku text,
  qty numeric,
  store text,
  channel text,
  order_time text,
  source_url text
);

create table if not exists public.offline_lock (
  id bigint generated always as identity primary key,
  sku text,
  qty numeric,
  lock_order_no text,
  lock_status text,
  order_time text,
  source_url text
);

create table if not exists public.warehouse_backlog (
  id bigint generated always as identity primary key,
  slip_no text,
  warehouse text,
  doc_type text,
  sku_count numeric,
  status_code text,
  creator text,
  operator text,
  bigseller_created_at text,
  bigseller_updated_at text,
  source_url text,
  synced_at timestamptz
);

create table if not exists public.warehouse_stock_count_kpi (
  id bigint generated always as identity primary key,
  month text not null,
  week_number integer not null,
  week_range text,
  sku_target numeric,
  sku_counted numeric,
  stock_accuracy numeric,
  accuracy_target numeric,
  value_total numeric,
  value_short numeric,
  value_over numeric,
  value_kpi_pct numeric,
  value_kpi_target numeric,
  source_url text,
  synced_at timestamptz,
  unique (month, week_number)
);

alter table public.sales_summary enable row level security;
alter table public.best_sellers enable row level security;
alter table public.order_funnel_summary enable row level security;
alter table public.cancelled_after_pack enable row level security;
alter table public.operator_wave_ranking enable row level security;
alter table public.operator_wave_ranking_daily enable row level security;
alter table public.pending_order_demand enable row level security;
alter table public.offline_lock enable row level security;
alter table public.warehouse_backlog enable row level security;
alter table public.warehouse_stock_count_kpi enable row level security;
