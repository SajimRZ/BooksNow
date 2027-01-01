-- Version-one support messages used AES-GCM. After removing those records,
-- require all newly stored support messages to use the ECC-only envelope.
alter table public.app_documents
  drop constraint if exists app_documents_support_message_envelope_version_check;

alter table public.app_documents
  add constraint app_documents_support_message_envelope_version_check
  check (
    collection <> 'supportMessages'
    or (
      document ? 'envelope'
      and jsonb_typeof(document -> 'envelope') = 'object'
      and document -> 'envelope' ->> 'version' = '2'
    )
  );
