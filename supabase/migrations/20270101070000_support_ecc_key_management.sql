create table if not exists public.support_ecc_key_records (
  id text primary key,
  key_version text not null unique check (key_version ~ '^support-ecc-v[0-9]+$'),
  status text not null check (status in ('active', 'prepared', 'retired', 'revoked')),
  curve text not null check (curve = 'P-256'),
  public_key_x text not null check (public_key_x ~ '^[0-9]+$'),
  public_key_y text not null check (public_key_y ~ '^[0-9]+$'),
  encrypted_key_payload text not null,
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  retired_at timestamptz,
  revoked_at timestamptz
);

alter table public.support_ecc_key_records enable row level security;
revoke all on table public.support_ecc_key_records from anon, authenticated;
grant all on table public.support_ecc_key_records to service_role;

create index if not exists support_ecc_key_records_status_idx
  on public.support_ecc_key_records (status);

create unique index if not exists support_ecc_key_records_single_active_uidx
  on public.support_ecc_key_records ((status))
  where status = 'active';

create or replace function public.activate_support_ecc_key_version(target_key_version text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1
    from public.support_ecc_key_records
    where key_version = target_key_version
      and status in ('prepared', 'active')
  ) then
    raise exception 'Support ECC key version % is not prepared for activation', target_key_version;
  end if;

  update public.support_ecc_key_records
  set status = 'retired',
      retired_at = now()
  where status = 'active'
    and key_version <> target_key_version;

  update public.support_ecc_key_records
  set status = 'active',
      activated_at = coalesce(activated_at, now()),
      retired_at = null,
      revoked_at = null
  where key_version = target_key_version;
end;
$$;

revoke all on function public.activate_support_ecc_key_version(text) from public, anon, authenticated;
grant execute on function public.activate_support_ecc_key_version(text) to service_role;

do $$
begin
  if exists (
    select 1
    from public.app_documents
    where collection = 'supportMessages'
      and not (
        coalesce(
          document -> 'envelope' ->> 'version' = '2'
          or (
            document -> 'envelope' ->> 'version' = '3'
            and coalesce(
              jsonb_typeof(document -> 'envelope' -> 'keyVersion') = 'string'
              and document -> 'envelope' ->> 'keyVersion' ~ '^support-ecc-v[0-9]+$',
              false
            )
          ),
          false
        )
      )
  ) then
    raise exception 'Remove or repair unsupported support message envelopes before applying the ECC key-management migration';
  end if;
end
$$;

alter table public.app_documents
  drop constraint if exists app_documents_support_message_envelope_version_check;

alter table public.app_documents
  add constraint app_documents_support_message_envelope_version_check
  check (
    collection <> 'supportMessages'
    or coalesce(
      (
        document ? 'envelope'
        and jsonb_typeof(document -> 'envelope') = 'object'
        and coalesce(
          document -> 'envelope' ->> 'version' = '2'
          or (
            document -> 'envelope' ->> 'version' = '3'
            and coalesce(
              jsonb_typeof(document -> 'envelope' -> 'keyVersion') = 'string'
              and document -> 'envelope' ->> 'keyVersion' ~ '^support-ecc-v[0-9]+$',
              false
            )
          ),
          false
        )
      ),
      false
    )
  );
