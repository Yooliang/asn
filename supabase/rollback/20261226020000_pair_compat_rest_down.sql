begin;

set local lock_timeout = '5s';

create or replace function relay.stored_letter(m relay.messages) returns jsonb
 language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object(
      'id', (m).id, 'from_node', relay.person_view_node((m).tenant_id, (m).from_node, (m).from_agent, (m).person_user), 'from_agent', (m).from_agent,
      'to_node', (m).to_node, 'to_agent', (m).to_agent, 'body', (m).body,
      'to_partner_id', (m).to_partner_id, 'from_partner_id', (m).from_partner_id, 'about_partner_id', (m).about_partner_id,
      'reply_to', (m).reply_to, 'created_at', (m).created_at, 'expects_reply', (m).expects_reply,
      'fanout_id', (m).fanout_id, 'voice', (m).voice, 'kind', (m).kind, 'from_owner', relay.node_is_owners((m).from_node),
      'sender_display', case when (m).owner_signed or (m).person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = (m).tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.kind = 'cloud' then 'cloud' else (select r.engine from relay.roster r where r.node = (m).from_node and r.name = (m).from_agent) end,
      'trust', case when (m).owner_signed then 'owner' else 'member' end)
    || coalesce((select jsonb_build_object('room', l.room_id, 'seq', l.seq) from relay.dm_legacy_ids l where l.legacy_id = (m).id), '{}'::jsonb)
    from relay.nodes f where f.id = (m).from_node
$function$;

drop function if exists relay.pair_seed(text, text, uuid, text, text, integer);
drop function if exists relay.pair_take_marks(uuid, text, jsonb);
drop function if exists relay.pair_marks(uuid, jsonb);
drop function if exists relay.pair_last_ack(text, text);
drop function if exists relay.mail_waiting(text);
drop function if exists relay.pair_origin(text, uuid);
alter table relay.messages drop column if exists reply_ref;

commit;
