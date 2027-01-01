create table if not exists public.rsa_document_encryption_schema (
  version integer primary key,
  created_at timestamptz not null default now()
);

alter table public.rsa_document_encryption_schema enable row level security;
revoke all on table public.rsa_document_encryption_schema from anon, authenticated;
grant all on table public.rsa_document_encryption_schema to service_role;

drop index if exists public.app_documents_users_email_uidx;
create unique index app_documents_users_email_uidx
  on public.app_documents ((document #>> '{_rsaProtected,lookup,email}'))
  where collection = 'users';

drop index if exists public.app_documents_memberships_library_user_uidx;
create unique index app_documents_memberships_library_user_uidx
  on public.app_documents (
    (document #>> '{_rsaProtected,lookup,libraryId}'),
    (document #>> '{_rsaProtected,lookup,userId}')
  )
  where collection = 'memberships';

drop index if exists public.app_documents_open_loans_copy_uidx;
create unique index app_documents_open_loans_copy_uidx
  on public.app_documents ((document #>> '{_rsaProtected,lookup,copyId}'))
  where collection = 'loans'
    and document #>> '{_rsaProtected,lookup,isOpen}' = 'true';

drop index if exists public.app_documents_notifications_dedupe_uidx;
create unique index app_documents_notifications_dedupe_uidx
  on public.app_documents ((document #>> '{_rsaProtected,lookup,dedupeKey}'))
  where collection = 'notifications';

drop index if exists public.app_documents_reviews_book_user_uidx;
create unique index app_documents_reviews_book_user_uidx
  on public.app_documents (
    (document #>> '{_rsaProtected,lookup,bookId}'),
    (document #>> '{_rsaProtected,lookup,userId}')
  )
  where collection = 'reviews';

drop index if exists public.app_documents_loans_user_idx;
create index app_documents_loans_user_idx
  on public.app_documents ((document #>> '{_rsaProtected,lookup,userId}'))
  where collection = 'loans';

drop index if exists public.app_documents_holds_book_status_idx;
create index app_documents_holds_book_status_idx
  on public.app_documents (
    (document #>> '{_rsaProtected,lookup,bookId}'),
    (document #>> '{_rsaProtected,lookup,status}')
  )
  where collection = 'holds';

drop index if exists public.app_documents_activity_library_created_idx;
create index app_documents_activity_library_created_idx
  on public.app_documents (
    (document #>> '{_rsaProtected,lookup,libraryId}'),
    (document #>> '{_rsaProtected,lookup,createdAt}')
  )
  where collection = 'activity';

insert into public.rsa_document_encryption_schema (version)
values (1)
on conflict (version) do nothing;
