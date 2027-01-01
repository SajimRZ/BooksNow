do $$
declare
  tbl text;
  col record;
  constraint_row record;
  index_row record;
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
    for constraint_row in
      select conname
      from pg_constraint
      where conrelid = format('public.%I', tbl)::regclass
        and contype <> 'p'
    loop
      execute format('alter table public.%I drop constraint %I', tbl, constraint_row.conname);
    end loop;

    for index_row in
      select indexrelid::regclass as index_name
      from pg_index
      where indrelid = format('public.%I', tbl)::regclass
        and not indisprimary
    loop
      execute format('drop index %s', index_row.index_name);
    end loop;

    for col in
      select column_name
      from information_schema.columns
      where table_schema = 'public'
        and table_name = tbl
        and column_name not in ('id', 'encrypted_document')
    loop
      execute format('update public.%I set %I = null', tbl, col.column_name);
      execute format(
        'alter table public.%I alter column %I drop not null, alter column %I drop default, '
        'alter column %I type text using %I::text',
        tbl,
        col.column_name,
        col.column_name,
        col.column_name,
        col.column_name
      );
    end loop;

    execute format('alter table public.%I drop column if exists encrypted_document', tbl);
  end loop;
end;
$$;

create or replace function public.has_rsa_field_ciphertexts(
  p_doc jsonb,
  p_fields text[]
)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog, public
as $$
declare
  v_fields jsonb;
  field_name text;
  field_value jsonb;
  ciphertext text;
begin
  v_fields := p_doc #> '{_rsaProtected,fields}';
  if jsonb_typeof(v_fields) is distinct from 'object' then
    return false;
  end if;

  foreach field_name in array p_fields loop
    if not (v_fields ? field_name) then
      return false;
    end if;

    field_value := v_fields -> field_name;
    if jsonb_typeof(field_value) = 'null' then
      continue;
    end if;
    if jsonb_typeof(field_value) <> 'string' then
      return false;
    end if;

    ciphertext := field_value #>> '{}';
    if ciphertext !~ '^rsa-[A-Za-z0-9._-]+:' then
      return false;
    end if;
  end loop;
  return true;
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
declare
  v_fields text[];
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
    or coalesce(p_doc #>> '{_rsaProtected,payload}', '') !~ '^rsa-[A-Za-z0-9._-]+:'
    or jsonb_typeof(p_doc #> '{_rsaProtected,lookup}') is distinct from 'object'
  then
    raise exception 'Refusing to mirror an unencrypted % document %', p_collection, p_id;
  end if;

  case p_collection
    when 'users' then
      v_fields := array[
        'email', 'name', 'image', 'passwordHash', 'totpSecret', 'totpEnabled',
        'isDemo', 'lastSeenAt', 'createdAt'
      ];
    when 'memberships' then
      v_fields := array['libraryId', 'userId', 'role', 'createdAt'];
    when 'loans' then
      v_fields := array[
        'libraryId', 'bookId', 'copyId', 'userId', 'issuedById',
        'borrowedAt', 'dueAt', 'returnedAt', 'renewals'
      ];
    when 'holds' then
      v_fields := array['libraryId', 'bookId', 'userId', 'status', 'readyAt', 'expiresAt', 'createdAt'];
    when 'fines' then
      v_fields := array[
        'libraryId', 'userId', 'loanId', 'amountCents', 'reason', 'status',
        'note', 'resolvedAt', 'resolvedById', 'createdAt'
      ];
    when 'notifications' then
      v_fields := array[
        'userId', 'libraryId', 'kind', 'title', 'body', 'href', 'dedupeKey',
        'i18n', 'readAt', 'emailedAt', 'createdAt'
      ];
    when 'reviews' then
      v_fields := array['bookId', 'userId', 'rating', 'body', 'createdAt'];
    when 'activity' then
      v_fields := array[
        'libraryId', 'actorId', 'action', 'bookId', 'subjectUserId',
        'message', 'i18n', 'createdAt'
      ];
  end case;

  if not public.has_rsa_field_ciphertexts(p_doc, v_fields) then
    raise exception 'Refusing to mirror % document % with missing or unencrypted field values', p_collection, p_id;
  end if;

  case p_collection
    when 'users' then
      insert into public.users (
        id, email, name, image, password_hash, totp_secret, totp_enabled,
        is_demo, last_seen_at, created_at
      ) values (
        p_id,
        p_doc #>> '{_rsaProtected,fields,email}',
        p_doc #>> '{_rsaProtected,fields,name}',
        p_doc #>> '{_rsaProtected,fields,image}',
        p_doc #>> '{_rsaProtected,fields,passwordHash}',
        p_doc #>> '{_rsaProtected,fields,totpSecret}',
        p_doc #>> '{_rsaProtected,fields,totpEnabled}',
        p_doc #>> '{_rsaProtected,fields,isDemo}',
        p_doc #>> '{_rsaProtected,fields,lastSeenAt}',
        p_doc #>> '{_rsaProtected,fields,createdAt}'
      )
      on conflict (id) do update set
        email = excluded.email,
        name = excluded.name,
        image = excluded.image,
        password_hash = excluded.password_hash,
        totp_secret = excluded.totp_secret,
        totp_enabled = excluded.totp_enabled,
        is_demo = excluded.is_demo,
        last_seen_at = excluded.last_seen_at,
        created_at = excluded.created_at;
    when 'memberships' then
      insert into public.memberships (id, library_id, user_id, role, created_at)
      values (
        p_id,
        p_doc #>> '{_rsaProtected,fields,libraryId}',
        p_doc #>> '{_rsaProtected,fields,userId}',
        p_doc #>> '{_rsaProtected,fields,role}',
        p_doc #>> '{_rsaProtected,fields,createdAt}'
      )
      on conflict (id) do update set
        library_id = excluded.library_id,
        user_id = excluded.user_id,
        role = excluded.role,
        created_at = excluded.created_at;
    when 'loans' then
      insert into public.loans (
        id, library_id, book_id, copy_id, user_id, issued_by_id,
        borrowed_at, due_at, returned_at, renewals
      ) values (
        p_id,
        p_doc #>> '{_rsaProtected,fields,libraryId}',
        p_doc #>> '{_rsaProtected,fields,bookId}',
        p_doc #>> '{_rsaProtected,fields,copyId}',
        p_doc #>> '{_rsaProtected,fields,userId}',
        p_doc #>> '{_rsaProtected,fields,issuedById}',
        p_doc #>> '{_rsaProtected,fields,borrowedAt}',
        p_doc #>> '{_rsaProtected,fields,dueAt}',
        p_doc #>> '{_rsaProtected,fields,returnedAt}',
        p_doc #>> '{_rsaProtected,fields,renewals}'
      )
      on conflict (id) do update set
        library_id = excluded.library_id,
        book_id = excluded.book_id,
        copy_id = excluded.copy_id,
        user_id = excluded.user_id,
        issued_by_id = excluded.issued_by_id,
        borrowed_at = excluded.borrowed_at,
        due_at = excluded.due_at,
        returned_at = excluded.returned_at,
        renewals = excluded.renewals;
    when 'holds' then
      insert into public.holds (
        id, library_id, book_id, user_id, status, ready_at, expires_at, created_at
      ) values (
        p_id,
        p_doc #>> '{_rsaProtected,fields,libraryId}',
        p_doc #>> '{_rsaProtected,fields,bookId}',
        p_doc #>> '{_rsaProtected,fields,userId}',
        p_doc #>> '{_rsaProtected,fields,status}',
        p_doc #>> '{_rsaProtected,fields,readyAt}',
        p_doc #>> '{_rsaProtected,fields,expiresAt}',
        p_doc #>> '{_rsaProtected,fields,createdAt}'
      )
      on conflict (id) do update set
        library_id = excluded.library_id,
        book_id = excluded.book_id,
        user_id = excluded.user_id,
        status = excluded.status,
        ready_at = excluded.ready_at,
        expires_at = excluded.expires_at,
        created_at = excluded.created_at;
    when 'fines' then
      insert into public.fines (
        id, library_id, user_id, loan_id, amount_cents, reason, status,
        note, resolved_at, resolved_by_id, created_at
      ) values (
        p_id,
        p_doc #>> '{_rsaProtected,fields,libraryId}',
        p_doc #>> '{_rsaProtected,fields,userId}',
        p_doc #>> '{_rsaProtected,fields,loanId}',
        p_doc #>> '{_rsaProtected,fields,amountCents}',
        p_doc #>> '{_rsaProtected,fields,reason}',
        p_doc #>> '{_rsaProtected,fields,status}',
        p_doc #>> '{_rsaProtected,fields,note}',
        p_doc #>> '{_rsaProtected,fields,resolvedAt}',
        p_doc #>> '{_rsaProtected,fields,resolvedById}',
        p_doc #>> '{_rsaProtected,fields,createdAt}'
      )
      on conflict (id) do update set
        library_id = excluded.library_id,
        user_id = excluded.user_id,
        loan_id = excluded.loan_id,
        amount_cents = excluded.amount_cents,
        reason = excluded.reason,
        status = excluded.status,
        note = excluded.note,
        resolved_at = excluded.resolved_at,
        resolved_by_id = excluded.resolved_by_id,
        created_at = excluded.created_at;
    when 'notifications' then
      insert into public.notifications (
        id, user_id, library_id, kind, title, body, href, dedupe_key,
        i18n, read_at, emailed_at, created_at
      ) values (
        p_id,
        p_doc #>> '{_rsaProtected,fields,userId}',
        p_doc #>> '{_rsaProtected,fields,libraryId}',
        p_doc #>> '{_rsaProtected,fields,kind}',
        p_doc #>> '{_rsaProtected,fields,title}',
        p_doc #>> '{_rsaProtected,fields,body}',
        p_doc #>> '{_rsaProtected,fields,href}',
        p_doc #>> '{_rsaProtected,fields,dedupeKey}',
        p_doc #>> '{_rsaProtected,fields,i18n}',
        p_doc #>> '{_rsaProtected,fields,readAt}',
        p_doc #>> '{_rsaProtected,fields,emailedAt}',
        p_doc #>> '{_rsaProtected,fields,createdAt}'
      )
      on conflict (id) do update set
        user_id = excluded.user_id,
        library_id = excluded.library_id,
        kind = excluded.kind,
        title = excluded.title,
        body = excluded.body,
        href = excluded.href,
        dedupe_key = excluded.dedupe_key,
        i18n = excluded.i18n,
        read_at = excluded.read_at,
        emailed_at = excluded.emailed_at,
        created_at = excluded.created_at;
    when 'reviews' then
      insert into public.reviews (id, book_id, user_id, rating, body, created_at)
      values (
        p_id,
        p_doc #>> '{_rsaProtected,fields,bookId}',
        p_doc #>> '{_rsaProtected,fields,userId}',
        p_doc #>> '{_rsaProtected,fields,rating}',
        p_doc #>> '{_rsaProtected,fields,body}',
        p_doc #>> '{_rsaProtected,fields,createdAt}'
      )
      on conflict (id) do update set
        book_id = excluded.book_id,
        user_id = excluded.user_id,
        rating = excluded.rating,
        body = excluded.body,
        created_at = excluded.created_at;
    when 'activity' then
      insert into public.activity (
        id, library_id, actor_id, action, book_id, subject_user_id,
        message, i18n, created_at
      ) values (
        p_id,
        p_doc #>> '{_rsaProtected,fields,libraryId}',
        p_doc #>> '{_rsaProtected,fields,actorId}',
        p_doc #>> '{_rsaProtected,fields,action}',
        p_doc #>> '{_rsaProtected,fields,bookId}',
        p_doc #>> '{_rsaProtected,fields,subjectUserId}',
        p_doc #>> '{_rsaProtected,fields,message}',
        p_doc #>> '{_rsaProtected,fields,i18n}',
        p_doc #>> '{_rsaProtected,fields,createdAt}'
      )
      on conflict (id) do update set
        library_id = excluded.library_id,
        actor_id = excluded.actor_id,
        action = excluded.action,
        book_id = excluded.book_id,
        subject_user_id = excluded.subject_user_id,
        message = excluded.message,
        i18n = excluded.i18n,
        created_at = excluded.created_at;
  end case;
end;
$$;

revoke all on function public.has_rsa_field_ciphertexts(jsonb, text[])
  from public, anon, authenticated;
grant execute on function public.has_rsa_field_ciphertexts(jsonb, text[])
  to service_role;
revoke all on function public.sync_protected_app_document_to_table(text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.sync_protected_app_document_to_table(text, text, jsonb)
  to service_role;
revoke all on function public.sync_app_document_to_table(text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.sync_app_document_to_table(text, text, jsonb)
  to service_role;

insert into public.rsa_document_encryption_schema (version)
values (3)
on conflict (version) do nothing;
