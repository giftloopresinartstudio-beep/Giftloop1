create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  name text not null default '',
  phone text not null default '',
  address text not null default '',
  pincode text not null default '',
  role text not null default 'customer' check (role in ('customer', 'admin')),
  created_at timestamptz not null default now()
);

create table if not exists public.products (
  id text primary key,
  name text not null,
  category text not null,
  sub text not null,
  price numeric(12,2) not null check (price >= 1),
  old_price numeric(12,2) not null check (old_price >= price),
  tag text not null,
  img text not null,
  images jsonb not null default '[]'::jsonb,
  specs jsonb not null default '[]'::jsonb,
  dimensions text,
  material text,
  published boolean not null default false,
  updated_at timestamptz not null default now(),
  sort_order bigint not null default 0
);

create table if not exists public.reviews (
  id text primary key,
  user_id uuid references public.profiles(id) on delete set null,
  name text not null,
  rating integer not null check (rating between 1 and 5),
  comment text not null check (char_length(comment) between 8 and 600),
  created_at timestamptz not null default now()
);

create index if not exists products_published_sort_idx on public.products (published, sort_order desc);
create index if not exists reviews_created_idx on public.reviews (created_at desc);

alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table public.reviews enable row level security;

drop policy if exists "Customers can read their own profile" on public.profiles;
create policy "Customers can read their own profile" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);
drop policy if exists "Customers can update their own profile" on public.profiles;
create policy "Customers can update their own profile" on public.profiles
  for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id and role = 'customer');

-- Catalog and reviews are accessed through the Edge Function using its server key.
-- No anonymous or authenticated direct table writes are granted to browsers.
revoke all on public.profiles, public.products, public.reviews from anon, authenticated;
grant select, update on public.profiles to authenticated;
grant select, update on public.profiles to service_role;
grant select, insert, update, delete on public.products, public.reviews to service_role;

create or replace function public.handle_new_giftloop_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, name, phone, address, pincode)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'name', ''),
    coalesce(new.raw_user_meta_data ->> 'phone', ''),
    coalesce(new.raw_user_meta_data ->> 'address', ''),
    coalesce(new.raw_user_meta_data ->> 'pincode', '')
  )
  on conflict (id) do update set
    email = excluded.email,
    name = excluded.name,
    phone = excluded.phone,
    address = excluded.address,
    pincode = excluded.pincode;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_giftloop on auth.users;
create trigger on_auth_user_created_giftloop
  after insert or update of email, raw_user_meta_data on auth.users
  for each row execute procedure public.handle_new_giftloop_user();

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 3500000, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = 3500000,
  allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp'];
