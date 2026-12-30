begin;

set local lock_timeout = '5s';

create or replace function relay.node_login(p_node text)
 returns uuid language sql stable security definer set search_path to ''
as $function$
  select n.owner_user from relay.nodes n
   where n.id = p_node and n.status = 'active' and n.owner_user is not null and public.asn_user_owns_node(n.owner_user, n.id);
$function$;

create or replace function relay.partner_login(p_partner text)
 returns uuid language sql stable security definer set search_path to ''
as $function$
  select relay.node_login(p.node) from relay.partners p where p.partner_id = p_partner;
$function$;

create or replace function relay.pair_login(p_msg relay.room_messages)
 returns uuid language sql stable security definer set search_path to ''
as $function$
  select case when (p_msg).from_identity like 'u:%' then (select t.owner_user from relay.tenants t where t.owner_user::text = substr((p_msg).from_identity, 3))
              when (p_msg).from_identity like 'p:%' then relay.partner_login(substr((p_msg).from_identity, 3)) end;
$function$;

create or replace function relay.mail_login(p_self text, p_user uuid, p_full boolean)
 returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_line text;
  v_account text;
  v_provider text;
begin
  if p_user is null then
    return null;
  end if;
  if not p_full or relay.partner_login(p_self) is distinct from p_user then
    select left(nullif(btrim(t.owner_name), ''), 60) into v_account from relay.tenants t where t.owner_user = p_user;
    return case when v_account is not null then jsonb_build_object('name', v_account) end;
  end if;
  select coalesce(nullif(btrim(i.line_name), ''), '') into v_line from relay.line_identities i where i.user_id = p_user limit 1;
  if v_line is not null then
    return jsonb_strip_nulls(jsonb_build_object('provider', 'line', 'name', left(nullif(v_line, ''), 60)));
  end if;
  select nullif(btrim(u.email), ''), to_jsonb(u) -> 'raw_app_meta_data' ->> 'provider' into v_account, v_provider from auth.users u where u.id = p_user;
  return case when v_account is not null then jsonb_strip_nulls(jsonb_build_object('provider', left(v_provider, 20), 'name', left(v_account, 120))) end;
end;
$function$;

revoke all on function relay.node_login(text) from public, anon, authenticated;
revoke all on function relay.partner_login(text) from public, anon, authenticated;
revoke all on function relay.pair_login(relay.room_messages) from public, anon, authenticated;
revoke all on function relay.mail_login(text, uuid, boolean) from public, anon, authenticated;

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
  for r in select * from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as x(key text, tip jsonb, self text, sender text, name text, waiting boolean, login jsonb) loop
    t := jsonb_populate_record(null::relay.mail_tips, r.tip);
    v_view := jsonb_build_object('v', t.v, 'at', relay.mail_tip_time(t.at), 'vendor', t.vendor, 'acts', to_jsonb(t.acts), 'status', t.status)
      || jsonb_strip_nulls(jsonb_build_object('login', r.login));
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
           'name', x.from_agent, 'waiting', true,
           'login', relay.mail_login(t.partner_id, case when x.kind is null then coalesce(x.person_user, relay.node_login(x.from_node)) end, true)))) into v_out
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
           'name', relay.dm_name(x.from_identity), 'waiting', not relay.pair_done(p_room, 'p:' || p_partner, p_node, x.seq, x.at),
           'login', relay.mail_login(p_partner, relay.pair_login(x), true)))) into v_out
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
           'name', relay.room_display_name(p_room, x.from_member), 'waiting', x.seq > p_waiting_from,
           'login', relay.mail_login(p_partner, coalesce(x.from_user, relay.partner_login(relay.room_tip_sender(x, p_partner))), false)))) into v_out
    from relay.room_messages x join relay.mail_tips t on t.room_id = x.room_id and t.room_seq = x.seq and t.partner_id = p_partner
   where x.room_id = p_room and x.seq = any(p_seqs) and x.seq > p_since;
  return v_out;
end;
$function$;

revoke all on function relay.mail_tip_views(jsonb) from public, anon, authenticated;
revoke all on function public.asn_relay_mail_tips(text, uuid[]) from public, anon, authenticated;
grant execute on function public.asn_relay_mail_tips(text, uuid[]) to service_role;
revoke all on function relay.pair_tips(text, text, text, bigint[]) from public, anon, authenticated;
revoke all on function relay.group_tips(text, text, bigint[], bigint, bigint) from public, anon, authenticated;

commit;
