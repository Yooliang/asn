begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_sent_status(p_node text, p_ids uuid[])
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'delivered_at', c.delivered_at,
        'acked_at', c.acked_at,
        'replied_at', least((
          select min(r.created_at)
          from relay.messages r
          where r.reply_to = any(c.ids)
            and coalesce(r.kind, '') not like 'notice:%'
        ), relay.dm_replied(m.id))
      )
    ),
    '[]'::jsonb
  ) || relay.pair_sent_status(p_node, p_ids)
  from relay.messages m
  cross join lateral (
    select array_agg(k.id) as ids, min(k.delivered_at) as delivered_at, min(k.acked_at) as acked_at
    from relay.messages k
    where k.id = m.id or k.fanout_id = m.fanout_id
  ) c
  where m.from_node = p_node
    and m.id = any(coalesce(p_ids, array[]::uuid[]))
    and not (relay.dm_rooms_on_node(p_node) and exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id));
$function$;

revoke all on function public.asn_relay_sent_status(text, uuid[]) from public, anon, authenticated;
grant execute on function public.asn_relay_sent_status(text, uuid[]) to service_role;

commit;
