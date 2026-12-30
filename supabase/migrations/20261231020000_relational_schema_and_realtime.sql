-- Normalized relational schema matching src/lib/db/schema.ts.
-- Exposes real typed tables in the Supabase Table Editor and enables Realtime
-- while automatically mirroring writes from public.app_documents so existing
-- application code continues to work without changes.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table if not exists public.libraries (
  id text primary key,
  name text not null,
  slug text not null unique,
  code text not null unique,
  tagline text,
  loan_days integer not null default 14,
  max_loans integer not null default 5,
  max_renewals integer not null default 2,
  hold_pickup_days integer not null default 3,
  fine_per_day_cents integer not null default 25,
  fine_grace_days integer not null default 0,
  max_fine_cents integer not null default 1000,
  lost_item_fee_cents integer not null default 2000,
  block_at_cents integer not null default 500,
  currency text not null default 'USD',
  created_at timestamptz not null default now()
);

create table if not exists public.users (
  id text primary key,
  email text not null unique,
  name text,
  image text,
  password_hash text,
  is_demo boolean not null default false,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.memberships (
  id text primary key,
  library_id text not null references public.libraries (id) on delete cascade,
  user_id text not null references public.users (id) on delete cascade,
  role text not null check (role in ('admin', 'librarian', 'member')),
  created_at timestamptz not null default now(),
  unique (library_id, user_id)
);

create table if not exists public.books (
  id text primary key,
  library_id text not null references public.libraries (id) on delete cascade,
  title text not null,
  author text not null,
  isbn text,
  genre text,
  tags text[] not null default '{}',
  published_year integer,
  publisher text,
  pages integer,
  language text not null default 'en',
  description text,
  cover_url text,
  location text,
  created_by_id text references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.copies (
  id text primary key,
  book_id text not null references public.books (id) on delete cascade,
  barcode text not null unique,
  condition text not null check (condition in ('new', 'good', 'fair', 'poor', 'damaged')),
  status text not null check (status in ('active', 'lost', 'withdrawn')),
  note text,
  acquired_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.loans (
  id text primary key,
  library_id text not null references public.libraries (id) on delete cascade,
  book_id text not null references public.books (id) on delete cascade,
  copy_id text not null references public.copies (id) on delete cascade,
  user_id text not null references public.users (id) on delete cascade,
  issued_by_id text references public.users (id) on delete set null,
  borrowed_at timestamptz not null default now(),
  due_at timestamptz not null,
  returned_at timestamptz,
  renewals integer not null default 0
);

create table if not exists public.holds (
  id text primary key,
  library_id text not null references public.libraries (id) on delete cascade,
  book_id text not null references public.books (id) on delete cascade,
  user_id text not null references public.users (id) on delete cascade,
  status text not null check (status in ('waiting', 'ready', 'fulfilled', 'cancelled', 'expired')),
  ready_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.fines (
  id text primary key,
  library_id text not null references public.libraries (id) on delete cascade,
  user_id text not null references public.users (id) on delete cascade,
  loan_id text references public.loans (id) on delete set null,
  amount_cents integer not null check (amount_cents >= 0),
  reason text not null check (reason in ('overdue', 'lost', 'damaged')),
  status text not null check (status in ('open', 'paid', 'waived')),
  note text,
  resolved_at timestamptz,
  resolved_by_id text references public.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id text primary key,
  user_id text not null references public.users (id) on delete cascade,
  library_id text not null references public.libraries (id) on delete cascade,
  kind text not null check (kind in ('due_soon', 'overdue', 'hold_ready', 'fine')),
  title text not null,
  body text not null,
  href text,
  dedupe_key text not null unique,
  i18n jsonb,
  read_at timestamptz,
  emailed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.reviews (
  id text primary key,
  book_id text not null references public.books (id) on delete cascade,
  user_id text not null references public.users (id) on delete cascade,
  rating integer not null check (rating between 1 and 5),
  body text,
  created_at timestamptz not null default now(),
  unique (book_id, user_id)
);

create table if not exists public.activity (
  id text primary key,
  library_id text not null references public.libraries (id) on delete cascade,
  actor_id text references public.users (id) on delete set null,
  action text not null,
  book_id text references public.books (id) on delete set null,
  subject_user_id text references public.users (id) on delete set null,
  message text not null,
  i18n jsonb,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 2. Indexes
-- ---------------------------------------------------------------------------

create index if not exists books_library_idx on public.books (library_id);
create index if not exists copies_book_idx on public.copies (book_id);
create unique index if not exists loans_open_copy_uidx on public.loans (copy_id) where returned_at is null;
create index if not exists loans_library_idx on public.loans (library_id);
create index if not exists loans_user_idx on public.loans (user_id);
create index if not exists holds_book_status_idx on public.holds (book_id, status);
create index if not exists holds_library_idx on public.holds (library_id);
create index if not exists fines_library_user_idx on public.fines (library_id, user_id);
create index if not exists notifications_user_created_idx on public.notifications (user_id, created_at desc);
create index if not exists reviews_book_idx on public.reviews (book_id);
create index if not exists activity_library_created_idx on public.activity (library_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 3. Row Level Security & grants (server-only access via service_role)
-- ---------------------------------------------------------------------------

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'libraries',
    'users',
    'memberships',
    'books',
    'copies',
    'loans',
    'holds',
    'fines',
    'notifications',
    'reviews',
    'activity'
  ] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on table public.%I from anon, authenticated', tbl);
    execute format('grant all on table public.%I to service_role', tbl);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Supabase Realtime publication
-- ---------------------------------------------------------------------------

do $$
declare
  tbl text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach tbl in array array[
      'app_documents',
      'libraries',
      'users',
      'memberships',
      'books',
      'copies',
      'loans',
      'holds',
      'fines',
      'notifications',
      'reviews',
      'activity'
    ] loop
      if not exists (
        select 1
        from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = tbl
      ) then
        execute format('alter publication supabase_realtime add table public.%I', tbl);
      end if;
    end loop;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Sync helper & trigger from public.app_documents -> relational tables
-- ---------------------------------------------------------------------------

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

    when 'users' then
      insert into public.users (
        id, email, name, image, password_hash, is_demo, last_seen_at, created_at
      ) values (
        p_id,
        p_doc ->> 'email',
        p_doc ->> 'name',
        p_doc ->> 'image',
        p_doc ->> 'passwordHash',
        coalesce((p_doc ->> 'isDemo')::boolean, false),
        (p_doc ->> 'lastSeenAt')::timestamptz,
        coalesce((p_doc ->> 'createdAt')::timestamptz, now())
      )
      on conflict (id) do update set
        email = excluded.email,
        name = excluded.name,
        image = excluded.image,
        password_hash = excluded.password_hash,
        is_demo = excluded.is_demo,
        last_seen_at = excluded.last_seen_at,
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
      -- Ignore unknown collections.
      null;
  end case;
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

  perform public.sync_app_document_to_table(new.collection, new.id, new.document);
  return new;
end;
$$;

drop trigger if exists app_documents_sync_trg on public.app_documents;
create trigger app_documents_sync_trg
  after insert or update or delete on public.app_documents
  for each row
  execute function public.handle_app_documents_sync();

-- ---------------------------------------------------------------------------
-- 6. One-time backfill from existing public.app_documents rows (FK order)
-- ---------------------------------------------------------------------------

do $$
declare
  rec record;
  col text;
begin
  foreach col in array array[
    'libraries',
    'users',
    'memberships',
    'books',
    'copies',
    'loans',
    'holds',
    'fines',
    'notifications',
    'reviews',
    'activity'
  ] loop
    for rec in
      select collection, id, document
      from public.app_documents
      where collection = col
    loop
      perform public.sync_app_document_to_table(rec.collection, rec.id, rec.document);
    end loop;
  end loop;
end $$;
