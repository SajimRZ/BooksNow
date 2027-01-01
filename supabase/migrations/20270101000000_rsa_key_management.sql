create table if not exists public.rsa_key_records (
  id text primary key,
  key_version text not null unique,
  status text not null check (status in ('active', 'retired', 'revoked')),
  public_modulus text not null,
  public_exponent text not null,
  encrypted_key_payload text not null,
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  retired_at timestamptz,
  revoked_at timestamptz
);

alter table public.rsa_key_records enable row level security;
revoke all on table public.rsa_key_records from anon, authenticated;
grant all on table public.rsa_key_records to service_role;

create index if not exists rsa_key_records_status_idx
  on public.rsa_key_records (status);
