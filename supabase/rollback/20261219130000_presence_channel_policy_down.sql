begin;

do $do$
begin
  if to_regclass('realtime.messages') is null then
    return;
  end if;

  execute $sql$drop policy if exists asn_presence_receive on realtime.messages$sql$;
  execute $sql$drop policy if exists asn_presence_send on realtime.messages$sql$;
end
$do$;

commit;
