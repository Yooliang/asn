begin;

do $$
begin
  if to_regclass('relay.cloud_channels') is not null then
    update relay.nodes set status = 'left', key_hash = 'revoked:' || gen_random_uuid()::text,
           bell_topic = 'revoked-bell-' || gen_random_uuid()::text
      where created_via = 'cloud-invite' and key_hash like 'pending:%'
        and id in (select joined_node from relay.cloud_channels where joined_node is not null);
  end if;
end
$$;
update relay.device_codes set status = 'expired' where ip_hash = 'cloud-channel-invite' and status = 'approved';

drop function if exists public.asn_cloud_channel_invite(uuid, text, text, text, text, text, text);
drop function if exists public.asn_cloud_channel_list(uuid, text);
drop function if exists public.asn_cloud_channels_report(text, jsonb);
drop table if exists relay.cloud_channels;

commit;
