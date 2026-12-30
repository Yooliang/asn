begin;

set local lock_timeout = '5s';

create or replace function relay.mail_tip_views(p_rows jsonb)
 returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
declare
  r record;
  t relay.mail_tips;
  v_pid text;
  v_view jsonb;
  v_seen jsonb := '{}';
  v_out jsonb := '{}';
begin
  for r in select * from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as x(key text, tip jsonb, self text, sender text, name text, waiting boolean) loop
    t := jsonb_populate_record(null::relay.mail_tips, r.tip);
    v_view := jsonb_build_object('v', t.v, 'at', relay.mail_tip_time(t.at), 'vendor', t.vendor, 'acts', to_jsonb(t.acts), 'status', t.status);
    if r.waiting and t.at < now() - interval '30 minutes' then
      foreach v_pid in array array_remove(array[r.self, r.sender], null) loop
        if not v_seen ? v_pid then
          v_seen := v_seen || jsonb_build_object(v_pid, relay.mail_tip_person(v_pid));
        end if;
      end loop;
      if jsonb_typeof(v_seen->r.self) = 'object' then
        v_view := v_view || jsonb_build_object('now', jsonb_build_object('at', relay.mail_tip_time(now()),
          'status', relay.mail_tip_status(v_seen->r.self, v_seen->r.sender, r.name)));
      end if;
    end if;
    v_out := v_out || jsonb_build_object(r.key, v_view);
  end loop;
  return v_out;
end;
$function$;

create or replace function public.asn_relay_mail_tips(p_node text, p_ids uuid[])
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  m relay.messages;
  v_out jsonb;
begin
  for m in select x.* from relay.messages x
            where x.id = any(p_ids[1:100]) and x.to_node = p_node and x.to_partner_id is not null and (x.kind is null or x.kind not like 'sys:%')
              and not exists (select 1 from relay.mail_tips t where t.mail_id = x.id) loop
    begin
      perform relay.mail_tip_keep(m);
    exception when others then
      raise warning 'mail tips failed sqlstate=%', sqlstate;
    end;
  end loop;
  select relay.mail_tip_views(jsonb_agg(jsonb_build_object('key', x.id, 'tip', to_jsonb(t), 'self', t.partner_id, 'sender', relay.mail_tip_sender(x),
           'name', x.from_agent, 'waiting', true))) into v_out
    from relay.messages x join relay.mail_tips t on t.mail_id = x.id
   where x.id = any(p_ids[1:100]) and x.to_node = p_node;
  return v_out || relay.pair_mail_tips(p_node, p_ids[1:100]);
end;
$function$;

create or replace function relay.pair_tips(p_node text, p_partner text, p_room text, p_seqs bigint[])
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  m relay.room_messages;
  v_out jsonb;
begin
  for m in select x.* from relay.room_messages x
            where x.room_id = p_room and x.seq = any(p_seqs) and relay.pair_tip_partner(x) = p_partner
              and not relay.pair_done(p_room, 'p:' || p_partner, p_node, x.seq, x.at)
              and not exists (select 1 from relay.mail_tips t where t.room_id = x.room_id and t.room_seq = x.seq)
              and not exists (select 1 from relay.mail_tips t where t.mail_id = x.legacy_id) loop
    begin
      perform relay.pair_tip_keep(m, p_partner);
    exception when others then
      raise warning 'pair tips failed sqlstate=%', sqlstate;
    end;
  end loop;
  select relay.mail_tip_views(jsonb_agg(jsonb_build_object('key', x.seq, 'tip', to_jsonb(t), 'self', p_partner, 'sender', relay.pair_tip_sender(x),
           'name', relay.dm_name(x.from_identity), 'waiting', not relay.pair_done(p_room, 'p:' || p_partner, p_node, x.seq, x.at)))) into v_out
    from relay.room_messages x
    cross join lateral (select k.* from relay.mail_tips k
       where (k.room_id = x.room_id and k.room_seq = x.seq) or k.mail_id = x.legacy_id
       order by k.at, k.id limit 1) t
   where x.room_id = p_room and x.seq = any(p_seqs) and relay.pair_tip_partner(x) = p_partner;
  return v_out;
end;
$function$;

create or replace function relay.group_tips(p_partner text, p_room text, p_seqs bigint[], p_since bigint, p_waiting_from bigint)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  m relay.room_messages;
  v_out jsonb;
begin
  for m in select x.* from relay.room_messages x
            where x.room_id = p_room and x.seq = any(p_seqs) and x.seq > greatest(p_since, p_waiting_from) and not x.is_seed and x.from_kind is distinct from 'system'
              and not exists (select 1 from relay.mail_tips t where t.room_id = x.room_id and t.room_seq = x.seq and t.partner_id = p_partner) loop
    begin
      perform relay.room_tip_keep(m, array[p_partner]);
    exception when others then
      raise warning 'room tips failed sqlstate=%', sqlstate;
    end;
  end loop;
  select relay.mail_tip_views(jsonb_agg(jsonb_build_object('key', x.seq, 'tip', to_jsonb(t), 'self', p_partner, 'sender', relay.room_tip_sender(x, p_partner),
           'name', relay.room_display_name(p_room, x.from_member), 'waiting', x.seq > p_waiting_from))) into v_out
    from relay.room_messages x join relay.mail_tips t on t.room_id = x.room_id and t.room_seq = x.seq and t.partner_id = p_partner
   where x.room_id = p_room and x.seq = any(p_seqs) and x.seq > p_since;
  return v_out;
end;
$function$;

drop function if exists relay.mail_login(text, uuid, boolean);
drop function if exists relay.pair_login(relay.room_messages);
drop function if exists relay.partner_login(text);
drop function if exists relay.node_login(text);

commit;
