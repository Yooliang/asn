begin;

do $do$
begin
  if to_regclass('realtime.messages') is null then
    return;
  end if;

  execute $sql$drop policy if exists asn_presence_receive on realtime.messages$sql$;

  execute $sql$
    create policy asn_presence_receive on realtime.messages
      as permissive for select to authenticated
      using (
        extension in ('broadcast', 'presence')
        and (select auth.jwt() ->> 'asn_scope') = 'presence'
        and coalesce((select auth.jwt() ->> 'asn_tenant'), '') <> ''
        and (select realtime.topic()) = 'asn-pres-' || (select auth.jwt() ->> 'asn_tenant')
      )
  $sql$;
end
$do$;

commit;
