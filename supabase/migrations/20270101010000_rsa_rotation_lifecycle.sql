alter table public.rsa_key_records
  drop constraint if exists rsa_key_records_status_check;

alter table public.rsa_key_records
  add constraint rsa_key_records_status_check
  check (status in ('active', 'prepared', 'retired', 'revoked'));

create unique index if not exists rsa_key_records_single_active_uidx
  on public.rsa_key_records ((status))
  where status = 'active';

create or replace function public.activate_rsa_key_version(target_key_version text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1
    from public.rsa_key_records
    where key_version = target_key_version
      and status in ('prepared', 'active')
  ) then
    raise exception 'RSA key version % is not prepared for activation', target_key_version;
  end if;

  update public.rsa_key_records
  set status = 'retired',
      retired_at = now()
  where status = 'active'
    and key_version <> target_key_version;

  update public.rsa_key_records
  set status = 'active',
      activated_at = coalesce(activated_at, now()),
      retired_at = null,
      revoked_at = null
  where key_version = target_key_version;
end;
$$;

revoke all on function public.activate_rsa_key_version(text) from public, anon, authenticated;
grant execute on function public.activate_rsa_key_version(text) to service_role;
