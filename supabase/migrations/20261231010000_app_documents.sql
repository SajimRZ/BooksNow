create table if not exists public.app_documents (
  collection text not null,
  id text not null,
  document jsonb not null check (jsonb_typeof(document) = 'object'),
  revision bigint not null default 0,
  primary key (collection, id)
);

alter table public.app_documents enable row level security;
revoke all on table public.app_documents from anon, authenticated;
grant all on table public.app_documents to service_role;

create unique index if not exists app_documents_libraries_slug_uidx
  on public.app_documents ((document ->> 'slug'))
  where collection = 'libraries';
create unique index if not exists app_documents_libraries_code_uidx
  on public.app_documents ((document ->> 'code'))
  where collection = 'libraries';
create unique index if not exists app_documents_users_email_uidx
  on public.app_documents ((document ->> 'email'))
  where collection = 'users';
create unique index if not exists app_documents_memberships_library_user_uidx
  on public.app_documents ((document ->> 'libraryId'), (document ->> 'userId'))
  where collection = 'memberships';
create unique index if not exists app_documents_copies_barcode_uidx
  on public.app_documents ((document ->> 'barcode'))
  where collection = 'copies';
create unique index if not exists app_documents_open_loans_copy_uidx
  on public.app_documents ((document ->> 'copyId'))
  where collection = 'loans' and document ->> 'returnedAt' is null;
create unique index if not exists app_documents_notifications_dedupe_uidx
  on public.app_documents ((document ->> 'dedupeKey'))
  where collection = 'notifications';
create unique index if not exists app_documents_reviews_book_user_uidx
  on public.app_documents ((document ->> 'bookId'), (document ->> 'userId'))
  where collection = 'reviews';

create index if not exists app_documents_collection_idx
  on public.app_documents (collection);
create index if not exists app_documents_books_library_idx
  on public.app_documents ((document ->> 'libraryId'))
  where collection = 'books';
create index if not exists app_documents_copies_book_idx
  on public.app_documents ((document ->> 'bookId'))
  where collection = 'copies';
create index if not exists app_documents_loans_user_idx
  on public.app_documents ((document ->> 'userId'))
  where collection = 'loans';
create index if not exists app_documents_holds_book_status_idx
  on public.app_documents ((document ->> 'bookId'), (document ->> 'status'))
  where collection = 'holds';
create index if not exists app_documents_activity_library_created_idx
  on public.app_documents ((document ->> 'libraryId'), (document ->> 'createdAt'))
  where collection = 'activity';
