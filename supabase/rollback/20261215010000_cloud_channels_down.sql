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

create or replace function public.asn_cloud_node_revoke(p_user uuid, p_node text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  update relay.nodes
     set status = 'left',
         key_hash = 'revoked:' || gen_random_uuid()::text,
         bell_topic = 'revoked-bell-' || gen_random_uuid()::text
   where id = p_node and owner_user = p_user and status = 'active' and created_via = 'cloud-invite'
     and p_user is not null;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  insert into relay.account_events (user_id, event, node) values (p_user, 'cloud_node_revoked', p_node);
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_cloud_node_revoke(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_cloud_node_revoke(uuid, text) to service_role;

commit;
