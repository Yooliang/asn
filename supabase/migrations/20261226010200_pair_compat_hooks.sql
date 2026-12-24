begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_send(
  p_from_node text, p_from_agent text, p_to_node text, p_to_agent text, p_body text, p_reply_to uuid,
  p_expects_reply boolean default null::boolean, p_signed_user uuid default null::uuid,
  p_as_person boolean default false)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_r jsonb;
begin
  if p_to_node is not null and p_to_agent is not null and exists (
    select 1 from relay.roster r
    where r.node = p_to_node and lower(r.name) = lower(p_to_agent) and r.receivable = false
  ) then
    return jsonb_build_object('error', 'not_receivable');
  end if;
  v_r := relay.pair_send($1, $2, $3, $4, p_body, p_reply_to, p_expects_reply, p_signed_user, p_as_person);
  if v_r is not null then
    return v_r;
  end if;
  return public.asn_relay_send_core(p_from_node, p_from_agent, p_to_node, p_to_agent, p_body, p_reply_to,
                                    p_expects_reply, p_signed_user, p_as_person);
end;
$function$;

create or replace function public.asn_relay_send_voice(
  p_from_node text, p_from_agent text, p_to_node text, p_to_agent text, p_body text, p_reply_to uuid,
  p_expects_reply boolean default null::boolean, p_signed_user uuid default null::uuid,
  p_as_person boolean default false, p_voice boolean default true)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_r jsonb;
begin
  v_r := public.asn_relay_send(p_from_node, p_from_agent, p_to_node, p_to_agent, p_body, p_reply_to,
                               p_expects_reply, p_signed_user, p_as_person);
  if p_voice is true and v_r ? 'id' and not (v_r ? 'error') then
    update relay.messages set voice = true
      where id = (v_r ->> 'id')::uuid and from_node = p_from_node;
    if not found then
      perform relay.pair_sent_mark(p_from_node, (v_r ->> 'id')::uuid, null, true);
    end if;
  end if;
  return v_r;
end;
$function$;

create or replace function public.asn_relay_send_idem(
  p_client_id uuid,
  p_from_node text, p_from_agent text, p_to_node text, p_to_agent text, p_body text, p_reply_to uuid,
  p_expects_reply boolean default null::boolean, p_signed_user uuid default null::uuid,
  p_as_person boolean default false, p_voice boolean default false)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_id uuid;
  v_r jsonb;
begin
  if p_client_id is null then
    if p_voice is true then
      return public.asn_relay_send_voice(p_from_node, p_from_agent, p_to_node, p_to_agent, p_body, p_reply_to,
                                         p_expects_reply, p_signed_user, p_as_person, true);
    end if;
    return public.asn_relay_send(p_from_node, p_from_agent, p_to_node, p_to_agent, p_body, p_reply_to,
                                 p_expects_reply, p_signed_user, p_as_person);
  end if;

  perform pg_advisory_xact_lock(hashtextextended('asn_send_idem:' || coalesce(p_from_node, '') || ':' || p_client_id::text, 0));

  select m.id into v_id from relay.messages m
    where m.from_node = p_from_node and m.client_id = p_client_id;
  if found then
    return jsonb_build_object('id', v_id, 'duplicate', true);
  end if;
  v_r := relay.dm_sent(p_from_node, p_client_id);
  if v_r is not null then
    return jsonb_build_object('id', v_r -> 'id', 'duplicate', true);
  end if;

  if p_voice is true then
    v_r := public.asn_relay_send_voice(p_from_node, p_from_agent, p_to_node, p_to_agent, p_body, p_reply_to,
                                       p_expects_reply, p_signed_user, p_as_person, true);
  else
    v_r := public.asn_relay_send(p_from_node, p_from_agent, p_to_node, p_to_agent, p_body, p_reply_to,
                                 p_expects_reply, p_signed_user, p_as_person);
  end if;
  if v_r ? 'id' and not (v_r ? 'error') then
    update relay.messages set client_id = p_client_id
      where id = (v_r ->> 'id')::uuid and from_node = p_from_node;
    if not found then
      perform relay.pair_sent_mark(p_from_node, (v_r ->> 'id')::uuid, p_client_id, false);
    end if;
  end if;
  return v_r;
end;
$function$;

create or replace function public.asn_relay_send_lookup(p_node text, p_client_id uuid)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select coalesce((select jsonb_build_object('id', m.id)
    from relay.messages m
   where p_client_id is not null and m.from_node = p_node and m.client_id = p_client_id
   limit 1), (select jsonb_build_object('id', s.j -> 'id') from (select relay.dm_sent(p_node, p_client_id) as j) s where s.j is not null));
$function$;

create or replace function public.asn_relay_sent_quota(p_from_node text, p_msg_id uuid)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_none constant jsonb := jsonb_build_object('state', 'unknown', 'window', null, 'resets_at', null, 'read_at', null);
  v_partner text;
  v_directed boolean;
begin
  if p_from_node is null or p_msg_id is null then
    return null;
  end if;
  select m.to_partner_id, m.to_agent is not null and m.person_user is null and m.fanout_id is null into v_partner, v_directed from relay.messages m where m.id = p_msg_id and m.from_node = p_from_node;
  if not found then
    select case when k.v like 'p:%' then substr(k.v, 3) end, k.v like 'p:%' or k.v like 'n:%/%' into v_partner, v_directed from (select relay.pair_peer(p_from_node, p_msg_id) as v) k where k.v is not null;
  end if;
  if not found or not v_directed then
    return null;
  end if;
  if v_partner is null then
    return v_none;
  end if;
  return public.asn_relay_partner_quota_for(p_from_node, v_partner);
end;
$function$;

create or replace function public.asn_relay_push_recipient_mail(p_node text, p_message_id uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare v_user uuid;
begin
  select m.person_user into v_user from relay.messages m where m.id = p_message_id and m.from_node = p_node;
  if not found then
    select substr(k.v, 3)::uuid into v_user from (select relay.pair_peer(p_node, p_message_id) as v) k where k.v like 'u:%';
  end if;
  return jsonb_build_object('user', v_user);
end;
$function$;

create or replace function public.asn_relay_attach_for(p_message_ids uuid[], p_room text, p_seqs bigint[])
 returns jsonb
 language sql
 security definer
 set search_path to ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
      'message_id', q.message_id, 'room_seq', q.room_seq, 'id', a.id, 'kind', a.kind, 'name', a.name,
      'mime', a.mime, 'bytes', a.bytes, 'width', a.width, 'height', a.height,
      'thumb', case when a.status = 'expired' or a.expires_at <= now() or a.removed_at is not null then null else a.thumb end,
      'expires_at', a.expires_at,
      'expired', (a.status = 'expired' or a.expires_at <= now() or a.removed_at is not null)
    ) order by a.created_at, a.id), '[]'::jsonb)
  from (
    select m.id as message_id, null::bigint as room_seq, a2.id as aid
    from relay.messages m join relay.attachments a2 on a2.message_id = coalesce(m.fanout_id, m.id)
    where m.id = any(coalesce(p_message_ids, array[]::uuid[]))
    union all
    select null::uuid, a3.room_seq, a3.id
    from relay.attachments a3
    where p_room is not null and a3.room_id = p_room and a3.room_seq = any(coalesce(p_seqs, array[]::bigint[]))
    union all
    select l.legacy_id, null::bigint, a4.id
    from relay.dm_legacy_ids l join relay.attachments a4 on a4.room_id = l.room_id and a4.room_seq = l.seq
    where l.legacy_id = any(coalesce(p_message_ids, array[]::uuid[]))
  ) q
  join relay.attachments a on a.id = q.aid
  where a.status in ('ready', 'expired');
$function$;

create or replace function public.asn_relay_attach_bind(p_node text, p_ids uuid[], p_message_id uuid, p_room text, p_seq bigint)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_n integer;
begin
  if p_room is null then
    select l.room_id, l.seq into p_room, p_seq from relay.dm_legacy_ids l
     where l.legacy_id = p_message_id and (relay.dm_rooms_on_node(p_node) or not exists (select 1 from relay.messages m where m.id = p_message_id));
  end if;
  update relay.attachments
    set message_id = case when p_room is null then p_message_id else null end,
        room_id = p_room,
        room_seq = case when p_room is null then null else p_seq end
    where id = any(coalesce(p_ids, array[]::uuid[])) and owner_node = p_node and status = 'ready'
      and message_id is null and room_id is null and expires_at > now();
  get diagnostics v_n = row_count;
  return jsonb_build_object('bound', v_n);
end;
$function$;

create or replace function public.asn_relay_attach_missing(p_node text, p_ids uuid[], p_message_id uuid)
 returns uuid[]
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select coalesce(array_agg(s.x order by s.o), array[]::uuid[])
    from (select t.x, min(t.o) as o
            from unnest(coalesce(p_ids, array[]::uuid[])) with ordinality as t(x, o)
           group by t.x) s
   where not exists (
     select 1 from relay.attachments a
      where a.id = s.x and a.owner_node = p_node and (a.message_id = p_message_id
       or exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = p_message_id and l.room_id = a.room_id and l.seq = a.room_seq))
   );
$function$;

create or replace function public.asn_relay_inbox(p_node text, p_exclude_agents text[] DEFAULT NULL::text[], p_after_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_out jsonb;
begin
  if relay.dm_rooms_on_node(p_node) then
    return relay.dm_inbox(p_node, null, null, p_exclude_agents, p_after_at, p_after_id, p_limit);
  end if;
  select coalesce(array_agg(s.id), array[]::uuid[]) into v_ids from (
    select m.id from relay.messages m
    where m.to_node = p_node and m.acked_at is null
      and (m.kind is null or m.kind not like 'sys:%')
      and (p_exclude_agents is null or m.to_agent is null or not (m.to_agent = any(p_exclude_agents)))
      and (p_after_at is null or (m.created_at, m.id) > (p_after_at, p_after_id))
    order by m.created_at, m.id limit least(greatest(coalesce(p_limit, 50), 1), 50)
  ) s;
  update relay.messages set delivered_at = now()
    where id = any(v_ids) and delivered_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'from_node', relay.person_view_node(m.tenant_id, m.from_node, m.from_agent, m.person_user), 'from_agent', m.from_agent,
      'to_node', m.to_node, 'to_agent', m.to_agent, 'body', m.body,
      'to_partner_id', m.to_partner_id, 'from_partner_id', m.from_partner_id, 'about_partner_id', m.about_partner_id,
      'reply_to', m.reply_to, 'created_at', m.created_at, 'expects_reply', m.expects_reply,
      'fanout_id', m.fanout_id, 'voice', m.voice,
      'kind', m.kind, 'from_owner', coalesce(f.owner_user is not null and f.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id), false),
      'sender_display', case when m.owner_signed or m.person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = m.tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.kind = 'cloud' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end) order by m.created_at, m.id), '[]'::jsonb)
    into v_out from relay.messages m join relay.nodes f on f.id = m.from_node where m.id = any(v_ids);
  return v_out;
end;
$function$;

create or replace function public.asn_relay_inbox_agent(p_node text, p_agent text, p_partner_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_out jsonb;
begin
  if p_partner_id is null then
    if p_agent is null or p_agent = '' then return '[]'::jsonb; end if;
  elsif not exists (select 1 from relay.partners p where p.partner_id = p_partner_id and p.node = p_node) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if relay.dm_rooms_on_node(p_node) then
    return relay.dm_inbox(p_node, $2, p_partner_id, null);
  end if;
  select coalesce(array_agg(s.id), array[]::uuid[]) into v_ids from (
    select m.id from relay.messages m
    where m.to_node = p_node and m.acked_at is null
      and case when p_partner_id is null then m.to_agent = p_agent
          else relay.mail_of_partner(m.to_node, m.to_agent, m.to_partner_id, p_partner_id) end
    order by m.created_at, m.id limit 50
  ) s;
  update relay.messages set delivered_at = now()
    where id = any(v_ids) and delivered_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'from_node', relay.person_view_node(m.tenant_id, m.from_node, m.from_agent, m.person_user), 'from_agent', m.from_agent,
      'to_node', m.to_node, 'to_agent', m.to_agent, 'body', m.body,
      'to_partner_id', m.to_partner_id, 'from_partner_id', m.from_partner_id, 'about_partner_id', m.about_partner_id,
      'reply_to', m.reply_to, 'created_at', m.created_at, 'expects_reply', m.expects_reply,
      'fanout_id', m.fanout_id, 'voice', m.voice,
      'kind', m.kind, 'from_owner', coalesce(f.owner_user is not null and f.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id), false),
      'sender_display', case when m.owner_signed or m.person_user is not null
         then (select nullif(btrim(t.owner_name), '') from relay.tenants t where t.id = m.tenant_id) end,
      'sender_device', f.name,
      'sender_engine', case when f.kind = 'cloud' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end) order by m.created_at, m.id), '[]'::jsonb)
    into v_out from relay.messages m join relay.nodes f on f.id = m.from_node where m.id = any(v_ids);
  return v_out;
end;
$function$;

create or replace function public.asn_relay_inbox_peek(p_node text, p_agent text, p_partner_id text default null)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_count integer;
  v_msgs jsonb;
begin
  if p_partner_id is null then
    if p_agent is null or p_agent = '' then
      return jsonb_build_object('count', 0, 'messages', '[]'::jsonb);
    end if;
  elsif not exists (select 1 from relay.partners p where p.partner_id = p_partner_id and p.node = p_node) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if relay.dm_rooms_on_node(p_node) then
    return relay.dm_peek(p_node, $2, p_partner_id);
  end if;
  select count(*) into v_count from relay.messages m
    where m.to_node = p_node and m.acked_at is null
      and case when p_partner_id is null then m.to_agent = p_agent
          else relay.mail_of_partner(m.to_node, m.to_agent, m.to_partner_id, p_partner_id) end;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'from_node', s.from_node, 'from_agent', s.from_agent,
      'to_partner_id', s.to_partner_id, 'from_partner_id', s.from_partner_id,
      'created_at', s.created_at, 'body', left(s.body, 200),
      'kind', s.kind, 'from_owner', s.from_owner) order by s.created_at, s.id), '[]'::jsonb)
    into v_msgs from (
      select m.id, m.from_node, m.from_agent, m.to_partner_id, m.from_partner_id, m.created_at, m.body, m.kind,
        coalesce((select n.owner_user is not null and n.owner_user = (select t.owner_user from relay.tenants t where t.id = m.tenant_id)
                    from relay.nodes n where n.id = m.from_node), false) as from_owner
      from relay.messages m
      where m.to_node = p_node and m.acked_at is null
        and case when p_partner_id is null then m.to_agent = p_agent
            else relay.mail_of_partner(m.to_node, m.to_agent, m.to_partner_id, p_partner_id) end
      order by m.created_at, m.id limit 50
    ) s;
  return jsonb_build_object('count', v_count, 'messages', v_msgs);
end;
$function$;

CREATE OR REPLACE FUNCTION public.asn_relay_ack(p_node text, p_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_n int;
begin
  update relay.messages set acked_at = now()
    where to_node = p_node and id = any(p_ids) and acked_at is null;
  get diagnostics v_n = row_count;
  if exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = any(p_ids)) then
    v_n := v_n + relay.dm_ack(p_node, null, null, p_ids);
  end if;
  return v_n;
end;
$function$;

create or replace function public.asn_relay_ack_agent(p_node text, p_agent text, p_ids uuid[], p_partner_id text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_n int;
begin
  if p_partner_id is null then
    if p_agent is null or p_agent = '' then return 0; end if;
  elsif not exists (select 1 from relay.partners p where p.partner_id = p_partner_id and p.node = p_node) then
    return -1;
  end if;
  update relay.messages m set acked_at = now()
    where m.to_node = p_node and m.id = any(p_ids) and m.acked_at is null
      and case when p_partner_id is null then m.to_agent = p_agent
          else relay.mail_of_partner(m.to_node, m.to_agent, m.to_partner_id, p_partner_id) end;
  get diagnostics v_n = row_count;
  if exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = any(p_ids)) then
    v_n := v_n + relay.dm_ack(p_node, $2, p_partner_id, p_ids);
  end if;
  return v_n;
end;
$function$;

create or replace function public.asn_relay_sent_status(p_node text, p_ids uuid[])
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'delivered_at', m.delivered_at,
        'acked_at', m.acked_at,
        'replied_at', least((
          select min(r.created_at)
          from relay.messages r
          where r.reply_to = m.id
        ), relay.dm_replied(m.id))
      )
    ),
    '[]'::jsonb
  ) || relay.pair_sent_status(p_node, p_ids)
  from relay.messages m
  where m.from_node = p_node
    and m.id = any(coalesce(p_ids, array[]::uuid[]))
    and not (relay.dm_rooms_on_node(p_node) and exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id));
$function$;

create or replace function public.asn_chat_history(p_user uuid, p_node text, p_partner_node text, p_partner_agent text, p_limit integer default 100, p_partner_id text default null::text, p_before timestamptz default null)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_tenant uuid;
  v_alias text := public.asn_person_alias(p_user);
  v_limit int := least(greatest(coalesce(p_limit, 100), 1), 200);
  v_pid text := null;
  v_out jsonb;
  v_on boolean := relay.dm_rooms_on_node(p_node);
  v_web boolean := coalesce((select n.kind = 'web' from relay.nodes n where n.id = p_node), false);
begin
  if not public.asn_user_owns_node(p_user, p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_partner_node is null or p_partner_node !~ '^[A-Za-z0-9_-]{1,32}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select tenant_id into v_tenant from relay.nodes where id = p_node;
  if p_partner_id is not null and exists (select 1 from relay.partners p where p.partner_id = p_partner_id and p.tenant_id = v_tenant) then
    v_pid := p_partner_id;
  end if;
  select coalesce(jsonb_agg(x.j order by x.at, x.gid), '[]'::jsonb) into v_out from (
    select g.gid, g.at, jsonb_build_object(
        'id', g.own_id, 'fanout_id', g.fanout_id, 'ids', g.ids, 'dir', g.dir, 'body', g.body, 'reply_to', g.reply_to,
        'created_at', g.at, 'delivered_at', g.delivered_at, 'acked_at', g.acked_at,
        'from_node', g.from_node,
        'kind', g.kind,
        'from_owner', coalesce((select n.owner_user is not null and n.owner_user = (select t.owner_user from relay.tenants t where t.id = v_tenant) from relay.nodes n where n.id = g.from_node), false),
        'from_node_name', (select nd.name from relay.nodes nd where nd.id = g.from_node and nd.tenant_id = v_tenant)) as j
    from (
      select * from (
      select coalesce(m.fanout_id, m.id) as gid,
             m.fanout_id as fanout_id,
             (array_agg(m.id order by coalesce(m.to_node = p_node, false) desc, m.created_at, m.id))[1] as own_id,
             array_agg(m.id order by m.created_at, m.id) as ids,
             case when bool_or(m.from_agent = v_alias) then 'me' else 'them' end as dir,
             min(m.created_at) as at,
             (array_agg(m.body order by m.created_at, m.id))[1] as body,
             (array_agg(m.reply_to order by m.created_at, m.id))[1] as reply_to,
             min(m.delivered_at) as delivered_at,
             min(m.acked_at) as acked_at,
             (array_agg(m.from_node order by m.created_at, m.id))[1] as from_node,
             (array_agg(m.kind order by m.created_at, m.id))[1] as kind
      from relay.messages m
      where m.tenant_id = v_tenant
        and m.person_user = p_user
        and m.created_at > now() - interval '90 days'
        and (p_before is null or m.created_at < p_before)
        and not (v_on and exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id))
        and (not v_web or m.kind is null or not relay.web_denied_notice(m.kind))
        and (
          (m.from_agent = v_alias and m.to_node = p_partner_node and coalesce(m.to_agent, '') = coalesce(p_partner_agent, ''))
          or (m.from_agent is distinct from v_alias and m.from_node = p_partner_node and coalesce(m.from_agent, '') = coalesce(p_partner_agent, ''))
          or (v_pid is not null and m.from_agent = v_alias and m.to_partner_id = v_pid)
          or (v_pid is not null and m.from_agent is distinct from v_alias and m.from_partner_id = v_pid)
        )
      group by coalesce(m.fanout_id, m.id), m.fanout_id
      order by min(m.created_at) desc, coalesce(m.fanout_id, m.id)
      limit v_limit
      ) o
      union all
      select h.* from relay.pair_history(p_user, p_partner_node, $4, v_pid, p_before, v_limit) h where v_on
      order by at desc, gid
      limit v_limit
    ) g
  ) x;
  return jsonb_build_object('messages', v_out);
end;
$function$;

create or replace function public.asn_relay_chat_note(p_node text, p_partner_id text, p_code text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_owner uuid;
  v_name text;
  v_text text := relay.chat_note_text(p_code);
  v_res jsonb;
  v_id uuid;
begin
  if p_partner_id is null or p_partner_id !~ '^p_[0-9a-f]{20}$' or v_text is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select owner_user into v_owner from relay.nodes where id = p_node and status = 'active';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  v_name := relay.partner_name_on(p_node, p_partner_id);
  if v_name is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_owner is null or not public.asn_user_owns_node(v_owner, p_node) then
    return jsonb_build_object('ok', true, 'notify', 'skipped', 'bell_topics', '[]'::jsonb);
  end if;
  perform pg_advisory_xact_lock(hashtext('chat_note:' || p_node));
  if (select count(distinct coalesce(fanout_id, id)) from relay.messages
        where from_node = p_node and kind like 'sys:%' and (kind like 'sys:handover%') = (p_code like 'handover%')
          and created_at > now() - interval '1 hour')
     + (select count(*) from relay.room_messages q
        where q.from_node = p_node and q.sys_topic like 'sys:%' and (q.sys_topic like 'sys:handover%') = (p_code like 'handover%')
          and q.at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('ok', true, 'notify', 'rate_limited', 'bell_topics', '[]'::jsonb);
  end if;
  v_res := relay.pair_note(p_node, p_partner_id, v_owner, p_code, case when left(p_code, 4) = 'ask_' then v_text else v_name || v_text end);
  if v_res is not null then
    return v_res;
  end if;
  v_res := public.asn_relay_send(p_node, v_name, public.asn_person_alias(v_owner), null, case when left(p_code, 4) = 'ask_' then v_text else v_name || v_text end, null, false, null, false);
  v_id := nullif(v_res ->> 'id', '')::uuid;
  if v_id is null then
    return jsonb_build_object('ok', true, 'notify', 'failed', 'bell_topics', '[]'::jsonb);
  end if;
  update relay.messages set kind = 'sys:' || p_code, from_partner_id = p_partner_id,
      acked_at = case when id = v_id and v_res ->> 'fanout' = '0' then now() else acked_at end
    where from_node = p_node and kind is null and (id = v_id or fanout_id = v_id);
  return jsonb_build_object('ok', true, 'notify', 'sent', 'id', v_id, 'bell_topics', coalesce(v_res -> 'bell_topics', '[]'::jsonb));
end;
$function$;

commit;
