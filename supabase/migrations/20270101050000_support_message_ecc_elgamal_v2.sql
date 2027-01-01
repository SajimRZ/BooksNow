do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'app_documents_support_message_envelope_version_check'
      and conrelid = 'public.app_documents'::regclass
  ) then
    alter table public.app_documents
      add constraint app_documents_support_message_envelope_version_check
      check (
        collection <> 'supportMessages'
        or (
          document ? 'envelope'
          and jsonb_typeof(document -> 'envelope') = 'object'
          and document -> 'envelope' ->> 'version' in ('1', '2')
        )
      );
  end if;
end
$$;
