-- Adds TOTP two-factor columns to public.users and updates the
-- app_documents sync trigger to mirror them.

alter table public.users
  add column if not exists totp_secret text,
  add column if not exists totp_enabled boolean not null default false;

create or replace function public.sync_app_document_to_table(
  p_collection text,
  p_id text,
  p_doc jsonb
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_collection = 'users' then
    insert into public.users (
      id, email, name, image, password_hash, totp_secret, totp_enabled, is_demo, last_seen_at, created_at
    ) values (
      p_id,
      p_doc ->> 'email',
      p_doc ->> 'name',
      p_doc ->> 'image',
      p_doc ->> 'passwordHash',
      p_doc ->> 'totpSecret',
      coalesce((p_doc ->> 'totpEnabled')::boolean, false),
      coalesce((p_doc ->> 'isDemo')::boolean, false),
      (p_doc ->> 'lastSeenAt')::timestamptz,
      coalesce((p_doc ->> 'createdAt')::timestamptz, now())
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
    return;
  end if;

  case p_collection
    when 'libraries' then
      insert into public.libraries (
        id, name, slug, code, tagline,
        loan_days, max_loans, max_renewals, hold_pickup_days,
        fine_per_day_cents, fine_grace_days, max_fine_cents,
        lost_item_fee_cents, block_at_cents, currency, created_at
      ) values (
        p_id,
        coalesce(p_doc ->> 'name', ''),
        p_doc ->> 'slug',
        p_doc ->> 'code',
        p_doc ->> 'tagline',
        coalesce((p_doc ->> 'loanDays')::integer, 14),
        coalesce((p_doc ->> 'maxLoans')::integer, 5),
        coalesce((p_doc ->> 'maxRenewals')::integer, 2),
        coalesce((p_doc ->> 'holdPickupDays')::integer, 3),
        coalesce((p_doc ->> 'finePerDayCents')::integer, 25),
        coalesce((p_doc ->> 'fineGraceDays')::integer, 0),
        coalesce((p_doc ->> 'maxFineCents')::integer, 1000),
        coalesce((p_doc ->> 'lostItemFeeCents')::integer, 2000),
        coalesce((p_doc ->> 'blockAtCents')::integer, 500),
        coalesce(p_doc ->> 'currency', 'USD'),
        coalesce((p_doc ->> 'createdAt')::timestamptz, now())
      )
      on conflict (id) do update set
        name = excluded.name,
        slug = excluded.slug,
        code = excluded.code,
        tagline = excluded.tagline,
        loan_days = excluded.loan_days,
        max_loans = excluded.max_loans,
        max_renewals = excluded.max_renewals,
        hold_pickup_days = excluded.hold_pickup_days,
        fine_per_day_cents = excluded.fine_per_day_cents,
        fine_grace_days = excluded.fine_grace_days,
        max_fine_cents = excluded.max_fine_cents,
        lost_item_fee_cents = excluded.lost_item_fee_cents,
        block_at_cents = excluded.block_at_cents,
        currency = excluded.currency,
        created_at = excluded.created_at;

    when 'memberships' then
      insert into public.memberships (
        id, library_id, user_id, role, created_at
      ) values (
        p_id,
        p_doc ->> 'libraryId',
        p_doc ->> 'userId',
        p_doc ->> 'role',
        coalesce((p_doc ->> 'createdAt')::timestamptz, now())
      )
      on conflict (id) do update set
        library_id = excluded.library_id,
        user_id = excluded.user_id,
        role = excluded.role,
        created_at = excluded.created_at;

    when 'books' then
      insert into public.books (
        id, library_id, title, author, isbn, genre, tags,
        published_year, publisher, pages, language, description,
        cover_url, location, created_by_id, created_at, updated_at
      ) values (
        p_id,
        p_doc ->> 'libraryId',
        coalesce(p_doc ->> 'title', ''),
        coalesce(p_doc ->> 'author', ''),
        p_doc ->> 'isbn',
        p_doc ->> 'genre',
        case
          when jsonb_typeof(p_doc -> 'tags') = 'array'
            then array(select jsonb_array_elements_text(p_doc -> 'tags'))
          else '{}'::text[]
        end,
        (p_doc ->> 'publishedYear')::integer,
        p_doc ->> 'publisher',
        (p_doc ->> 'pages')::integer,
        coalesce(p_doc ->> 'language', 'en'),
        p_doc ->> 'description',
        p_doc ->> 'coverUrl',
        p_doc ->> 'location',
        p_doc ->> 'createdById',
        coalesce((p_doc ->> 'createdAt')::timestamptz, now()),
        coalesce((p_doc ->> 'updatedAt')::timestamptz, now())
      )
      on conflict (id) do update set
        library_id = excluded.library_id,
        title = excluded.title,
        author = excluded.author,
        isbn = excluded.isbn,
        genre = excluded.genre,
        tags = excluded.tags,
        published_year = excluded.published_year,
        publisher = excluded.publisher,
        pages = excluded.pages,
        language = excluded.language,
        description = excluded.description,
        cover_url = excluded.cover_url,
        location = excluded.location,
        created_by_id = excluded.created_by_id,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at;

    when 'copies' then
      insert into public.copies (
        id, book_id, barcode, condition, status, note, acquired_at, created_at
      ) values (
        p_id,
        p_doc ->> 'bookId',
        p_doc ->> 'barcode',
        p_doc ->> 'condition',
        p_doc ->> 'status',
        p_doc ->> 'note',
        coalesce((p_doc ->> 'acquiredAt')::timestamptz, now()),
        coalesce((p_doc ->> 'createdAt')::timestamptz, now())
      )
      on conflict (id) do update set
        book_id = excluded.book_id,
        barcode = excluded.barcode,
        condition = excluded.condition,
        status = excluded.status,
        note = excluded.note,
        acquired_at = excluded.acquired_at,
        created_at = excluded.created_at;

    when 'loans' then
      insert into public.loans (
        id, library_id, book_id, copy_id, user_id, issued_by_id,
        borrowed_at, due_at, returned_at, renewals
      ) values (
        p_id,
        p_doc ->> 'libraryId',
        p_doc ->> 'bookId',
        p_doc ->> 'copyId',
        p_doc ->> 'userId',
        p_doc ->> 'issuedById',
        coalesce((p_doc ->> 'borrowedAt')::timestamptz, now()),
        (p_doc ->> 'dueAt')::timestamptz,
        (p_doc ->> 'returnedAt')::timestamptz,
        coalesce((p_doc ->> 'renewals')::integer, 0)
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
        p_doc ->> 'libraryId',
        p_doc ->> 'bookId',
        p_doc ->> 'userId',
        p_doc ->> 'status',
        (p_doc ->> 'readyAt')::timestamptz,
        (p_doc ->> 'expiresAt')::timestamptz,
        coalesce((p_doc ->> 'createdAt')::timestamptz, now())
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
        p_doc ->> 'libraryId',
        p_doc ->> 'userId',
        p_doc ->> 'loanId',
        coalesce((p_doc ->> 'amountCents')::integer, 0),
        p_doc ->> 'reason',
        p_doc ->> 'status',
        p_doc ->> 'note',
        (p_doc ->> 'resolvedAt')::timestamptz,
        p_doc ->> 'resolvedById',
        coalesce((p_doc ->> 'createdAt')::timestamptz, now())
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
        id, user_id, library_id, kind, title, body, href,
        dedupe_key, i18n, read_at, emailed_at, created_at
      ) values (
        p_id,
        p_doc ->> 'userId',
        p_doc ->> 'libraryId',
        p_doc ->> 'kind',
        coalesce(p_doc ->> 'title', ''),
        coalesce(p_doc ->> 'body', ''),
        p_doc ->> 'href',
        p_doc ->> 'dedupeKey',
        case when jsonb_typeof(p_doc -> 'i18n') = 'object' then p_doc -> 'i18n' else null end,
        (p_doc ->> 'readAt')::timestamptz,
        (p_doc ->> 'emailedAt')::timestamptz,
        coalesce((p_doc ->> 'createdAt')::timestamptz, now())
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
      insert into public.reviews (
        id, book_id, user_id, rating, body, created_at
      ) values (
        p_id,
        p_doc ->> 'bookId',
        p_doc ->> 'userId',
        (p_doc ->> 'rating')::integer,
        p_doc ->> 'body',
        coalesce((p_doc ->> 'createdAt')::timestamptz, now())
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
        p_doc ->> 'libraryId',
        p_doc ->> 'actorId',
        coalesce(p_doc ->> 'action', ''),
        p_doc ->> 'bookId',
        p_doc ->> 'subjectUserId',
        coalesce(p_doc ->> 'message', ''),
        case when jsonb_typeof(p_doc -> 'i18n') = 'object' then p_doc -> 'i18n' else null end,
        coalesce((p_doc ->> 'createdAt')::timestamptz, now())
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

    else
      null;
  end case;
end;
$$;
