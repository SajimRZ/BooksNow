do $$
declare
  tbl text;
  col record;
  constraint_row record;
  assignments text;
begin
  foreach tbl in array array[
    'users',
    'memberships',
    'loans',
    'holds',
    'fines',
    'notifications',
    'reviews',
    'activity'
  ] loop
    execute format(
      'alter table public.%I add column if not exists encrypted_document jsonb',
      tbl
    );

    for constraint_row in
      select conname
      from pg_constraint
      where conrelid = format('public.%I', tbl)::regclass
        and contype <> 'p'
    loop
      execute format('alter table public.%I drop constraint %I', tbl, constraint_row.conname);
    end loop;

    for col in
      select column_name
      from information_schema.columns
      where table_schema = 'public'
        and table_name = tbl
        and column_name not in ('id', 'encrypted_document')
    loop
      execute format(
        'alter table public.%I alter column %I drop not null, alter column %I drop default',
        tbl,
        col.column_name,
        col.column_name
      );
    end loop;

    select string_agg(format('%I = null', column_name), ', ')
    into assignments
    from information_schema.columns
    where table_schema = 'public'
      and table_name = tbl
      and column_name not in ('id', 'encrypted_document');

    execute format(
      'update public.%I set %s, encrypted_document = null',
      tbl,
      assignments
    );
  end loop;
end;
$$;

create or replace function public.sync_protected_app_document_to_table(
  p_collection text,
  p_id text,
  p_doc jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_collection not in (
    'users',
    'memberships',
    'loans',
    'holds',
    'fines',
    'notifications',
    'reviews',
    'activity'
  ) then
    raise exception 'Unsupported protected collection: %', p_collection;
  end if;

  if p_doc ->> '_id' is distinct from p_id
    or p_doc #>> '{_rsaProtected,payload}' is null
    or jsonb_typeof(p_doc #> '{_rsaProtected,lookup}') <> 'object'
  then
    raise exception 'Refusing to mirror an unencrypted % document %', p_collection, p_id;
  end if;

  execute format(
    'insert into public.%I (id, encrypted_document) values ($1, $2) '
    'on conflict (id) do update set encrypted_document = excluded.encrypted_document',
    p_collection
  )
  using p_id, p_doc;
end;
$$;

create or replace function public.handle_app_documents_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    case old.collection
      when 'libraries' then delete from public.libraries where id = old.id;
      when 'users' then delete from public.users where id = old.id;
      when 'memberships' then delete from public.memberships where id = old.id;
      when 'books' then delete from public.books where id = old.id;
      when 'copies' then delete from public.copies where id = old.id;
      when 'loans' then delete from public.loans where id = old.id;
      when 'holds' then delete from public.holds where id = old.id;
      when 'fines' then delete from public.fines where id = old.id;
      when 'notifications' then delete from public.notifications where id = old.id;
      when 'reviews' then delete from public.reviews where id = old.id;
      when 'activity' then delete from public.activity where id = old.id;
      else null;
    end case;
    return old;
  end if;

  if new.collection in (
    'users',
    'memberships',
    'loans',
    'holds',
    'fines',
    'notifications',
    'reviews',
    'activity'
  ) then
    perform public.sync_protected_app_document_to_table(new.collection, new.id, new.document);
  else
    perform public.sync_app_document_to_table(new.collection, new.id, new.document);
  end if;
  return new;
end;
$$;

revoke all on function public.sync_protected_app_document_to_table(text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.sync_protected_app_document_to_table(text, text, jsonb)
  to service_role;

insert into public.rsa_document_encryption_schema (version)
values (2)
on conflict (version) do nothing;
