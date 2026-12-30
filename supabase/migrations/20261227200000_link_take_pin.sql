begin;

drop function if exists public.asn_relay_link_take(text[], uuid, text, bigint);

create or replace function public.asn_relay_link_take(p_topics text[], p_mail uuid default null, p_room text default null, p_room_seq bigint default null, p_pin boolean default false)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_n relay.nodes%rowtype;
  v_user uuid;
  v_seq bigint;
  v_items jsonb;
  v_out jsonb := '[]'::jsonb;
  v_notices boolean := p_mail is null and p_room is null;
  r record;
begin
  for v_n in
    select n.* from relay.nodes n join relay.tenants t on t.id = n.tenant_id
     where n.bell_topic = any(p_topics) and n.status = 'active' and t.status = 'active' and t.features->'link_push' = 'true'::jsonb
       and (p_room is null or n.kind = 'web')
     order by n.id
  loop
    if v_n.kind = 'web' and not exists (select 1 from relay.web_sessions s where s.node_id = v_n.id and public.asn_relay_web_session_valid(s.session_id)
         and (not coalesce(p_pin, false) or relay.web_pin_state(s.user_id, s.opened_at) = '{}'::jsonb)) then
      continue;
    end if;
    v_user := case when v_n.kind = 'web' then v_n.owner_user end;
    v_items := '[]'::jsonb;
    insert into relay.link_seq (node, seq) values (v_n.id, floor(extract(epoch from now()))::bigint) on conflict (node) do nothing;
    select s.seq into v_seq from relay.link_seq s where s.node = v_n.id for update;
    for r in
      select x.* from (
        select m.id as mail_id, null::text as room_id, null::bigint as room_seq, m.created_at as at
          from relay.messages m
         where p_room is null and m.to_node = v_n.id and m.acked_at is null and (m.kind is null or m.kind not like 'sys:%')
           and (m.id = p_mail or m.fanout_id = p_mail or (v_notices and m.kind is not null and m.created_at > now() - interval '10 minutes'))
           and not exists (select 1 from relay.link_log l where l.node = v_n.id and l.mail_id = m.id)
        union all
        select null, g.room_id, g.seq, g.at
          from relay.room_members mb
          join relay.rooms rr on rr.id = mb.room_id
          join relay.room_messages g on g.room_id = mb.room_id and g.seq > mb.visible_from_seq
           and g.seq >= case when v_notices then rr.last_seq - 19 else p_room_seq end
         where p_mail is null and v_user is not null and mb.member = '~u:' || v_user::text and relay.room_is_member(mb.room_id, mb.member)
           and case when v_notices then g.from_kind = 'system' and g.at > now() - interval '10 minutes'
                    else mb.room_id = p_room and g.seq = p_room_seq end
           and not exists (select 1 from relay.link_log l where l.node = v_n.id and l.room_id = g.room_id and l.room_seq = g.seq)
      ) x
      order by x.at, x.mail_id, x.room_id, x.room_seq
      limit 50
    loop
      v_seq := v_seq + 1;
      insert into relay.link_log (node, seq, mail_id, room_id, room_seq) values (v_n.id, v_seq, r.mail_id, r.room_id, r.room_seq);
      v_items := v_items || jsonb_build_array(jsonb_build_object('seq', v_seq)
        || case when r.mail_id is not null then jsonb_build_object('mail', relay.link_mail_view(r.mail_id))
                else jsonb_build_object('room', r.room_id, 'room_seq', r.room_seq) end);
    end loop;
    if jsonb_array_length(v_items) > 0 then
      update relay.link_seq set seq = v_seq where node = v_n.id;
      delete from relay.link_log where node = v_n.id and at < now() - interval '3 days';
      v_out := v_out || jsonb_build_array(jsonb_build_object('node', v_n.id, 'tenant', v_n.tenant_id, 'user', v_user, 'items', v_items));
    end if;
  end loop;
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_link_take(text[], uuid, text, bigint, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_link_take(text[], uuid, text, bigint, boolean) to service_role;

commit;
