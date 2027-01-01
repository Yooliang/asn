begin;

set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION relay.room_member_key_move(p_room text, p_old text, p_new text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  update relay.room_members
     set member = p_new,
         display_name = case when nullif(btrim(display_name), '') is null or display_name = relay.room_member_name(p_old) then relay.room_member_name(p_new) else display_name end
   where room_id = p_room and member = p_old;
  update relay.room_messages set from_member = p_new where room_id = p_room and from_member = p_old;
  update relay.room_messages set suppressed = case when p_new = any(mentions) then array_remove(suppressed, p_old) else array_replace(suppressed, p_old, p_new) end where room_id = p_room and p_old = any(suppressed);
  update relay.room_messages set mentions = case when p_new = any(mentions) then array_remove(mentions, p_old) else array_replace(mentions, p_old, p_new) end where room_id = p_room and p_old = any(mentions);
  update relay.room_messages set wake_info = (select jsonb_agg(case when e.v->>'m' = p_old then jsonb_set(e.v, '{m}', to_jsonb(p_new)) else e.v end order by e.ord) from jsonb_array_elements(wake_info) with ordinality as e(v, ord) where e.v->>'m' is distinct from p_old or not wake_info @> jsonb_build_array(jsonb_build_object('m', p_new))) where room_id = p_room and jsonb_typeof(wake_info) = 'array' and wake_info @> jsonb_build_array(jsonb_build_object('m', p_old));
  update relay.room_wakes set target = p_new where room_id = p_room and target = p_old;
  update relay.room_confirms set requester = p_new where room_id = p_room and requester = p_old;
  update relay.room_card_requests set requester = p_new where room_id = p_room and requester = p_old;
  update relay.room_pins set updated_by = p_new where room_id = p_room and updated_by = p_old;
end;
$function$;
revoke all on function relay.room_member_key_move(text, text, text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION relay.partner_rooms_rekey(p_partner text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_node text;
  v_key text;
  r relay.room_members%rowtype;
  v_moved integer := 0;
begin
  select p.node, p.node || '~' || p.current_name into v_node, v_key from relay.partners p where p.partner_id = p_partner;
  if v_key is null then
    return 0;
  end if;
  perform 1 from relay.rooms o where o.id in (select m.room_id from relay.room_members m where m.partner_id = p_partner) order by o.id for update;
  for r in
    select * from relay.room_members m
     where m.partner_id = p_partner and m.member <> v_key and m.member not like '~%'
     order by m.room_id, m.left_at is not null, m.joined_at, m.member for update
  loop
    update relay.room_members b
       set partner_id = p_partner,
           role = case when r.role = 'owner' then r.role else b.role end,
           joined_via = case when b.joined_via = 'auto' then r.joined_via else b.joined_via end,
           joined_at = least(b.joined_at, r.joined_at),
           left_at = case when b.left_at is null or r.left_at is null then null else greatest(b.left_at, r.left_at) end,
           read_seq = greatest(b.read_seq, r.read_seq),
           visible_from_seq = least(b.visible_from_seq, r.visible_from_seq),
           invited_by = case when b.perm is null then r.invited_by else b.invited_by end,
           perm = case when b.perm is null then r.perm else b.perm end,
           ai_note = case when b.perm is null then r.ai_note else b.ai_note end,
           consent_at = case when b.perm is null then r.consent_at else b.consent_at end,
           consent_by = case when b.perm is null then r.consent_by else b.consent_by end,
           consent_version = case when b.perm is null then r.consent_version else b.consent_version end
     where b.room_id = r.room_id and b.member = v_key;
    if found then
      delete from relay.room_members d where d.room_id = r.room_id and d.member = r.member;
    end if;
    perform relay.room_member_key_move(r.room_id, r.member, v_key);
    v_moved := v_moved + 1;
  end loop;
  update relay.room_card_requests set ai_node = v_node where ai_partner = p_partner and ai_node <> v_node;
  update relay.ai_cards set ai_node = v_node where ai_partner = p_partner and ai_node <> v_node;
  return v_moved;
end;
$function$;
revoke all on function relay.partner_rooms_rekey(text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION relay.window_rename_members(p_node text, p_from text, p_to text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_old text;
  v_new text;
  r record;
  v_moved int := 0;
  v_conflicts int := 0;
begin
  if p_from is null or p_to is null
     or char_length(btrim(p_from)) not between 1 and 60 or char_length(btrim(p_to)) not between 1 and 60
     or position('~' in p_from) > 0 or position('~' in p_to) > 0 or p_from = p_to then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_old := p_node || '~' || p_from;
  v_new := p_node || '~' || p_to;
  for r in select m.room_id from relay.room_members m where m.member = v_old order by m.room_id for update loop
    if exists (select 1 from relay.room_members x where x.room_id = r.room_id and x.member = v_new) then
      v_conflicts := v_conflicts + 1;
      continue;
    end if;
    perform relay.room_member_key_move(r.room_id, v_old, v_new);
    v_moved := v_moved + 1;
  end loop;
  return jsonb_build_object('ok', true, 'moved', v_moved, 'conflicts', v_conflicts);
end;
$function$;
revoke all on function relay.window_rename_members(text, text, text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.asn_relay_partner_succeed(p_user uuid, p_caller text, p_predecessor text, p_node text, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_p relay.partners%rowtype;
  v_n relay.partners%rowtype;
  v_tenant uuid;
  v_a text;
  v_b text;
begin
  if p_user is null or p_predecessor is null or p_predecessor !~ '^p_[0-9a-f]{20}$'
     or p_node is null or p_name is null or char_length(p_name) not between 1 and 60 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not public.asn_user_owns_node(p_user, p_caller) or not public.asn_user_owns_node(p_user, p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select tenant_id into v_tenant from relay.nodes where id = p_node;

  select * into v_p from relay.partners where partner_id = p_predecessor;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_p.tenant_id is distinct from v_tenant then
    return jsonb_build_object('error', 'forbidden');
  end if;

  v_a := least(p_node, v_p.node);
  v_b := greatest(p_node, v_p.node);
  perform pg_advisory_xact_lock(hashtext('partner_sync:' || v_a));
  if v_b <> v_a then
    perform pg_advisory_xact_lock(hashtext('partner_sync:' || v_b));
  end if;

  select * into v_p from relay.partners where partner_id = p_predecessor for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_n from relay.partners where node = p_node and current_name = p_name for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_n.partner_id = v_p.partner_id then
    return jsonb_build_object('ok', true, 'partner_id', v_p.partner_id);
  end if;
  if v_p.current_name is not null and exists (
       select 1 from relay.roster r where r.node = v_p.node and r.name = v_p.current_name and r.seen_at > now() - relay.online_window()) then
    return jsonb_build_object('error', 'predecessor_live');
  end if;

  update relay.partner_sessions set ended_at = now() where partner_id = v_p.partner_id and ended_at is null;
  delete from relay.partner_sessions s where s.partner_id = v_n.partner_id
    and s.session_id in (select s2.session_id from relay.partner_sessions s2 where s2.partner_id = v_p.partner_id);
  update relay.partner_sessions set partner_id = v_p.partner_id where partner_id = v_n.partner_id;
  update relay.partners
     set usage_pruned = coalesce(usage_pruned, 0) + v_n.usage_pruned,
         usage_pruned_first_at = least(usage_pruned_first_at, v_n.usage_pruned_first_at)
   where partner_id = v_p.partner_id and v_n.usage_pruned is not null;
  delete from relay.partner_sessions s
    where s.partner_id = v_p.partner_id and s.ended_at is not null and s.session_id not in (
      select s2.session_id from relay.partner_sessions s2 where s2.partner_id = v_p.partner_id
      order by s2.started_at desc, s2.session_id limit 50);
  insert into relay.partner_names (partner_id, name, renamed_at)
    select v_p.partner_id, n.name, n.renamed_at from relay.partner_names n where n.partner_id = v_n.partner_id
    on conflict do nothing;
  update relay.messages set to_partner_id = v_p.partner_id where to_partner_id = v_n.partner_id;
  update relay.messages set from_partner_id = v_p.partner_id where from_partner_id = v_n.partner_id;
  update relay.partner_handovers set partner_id = v_p.partner_id where partner_id = v_n.partner_id and replaced_id is not null;
  if to_regprocedure('relay.pair_reident(text, text)') is not null then
    perform relay.pair_reident('p:' || v_n.partner_id, 'p:' || v_p.partner_id);
  end if;
  perform 1 from relay.rooms r where r.id in (
      select m.room_id from relay.room_members m where m.partner_id in (v_p.partner_id, v_n.partner_id)
      union select m.room_id from relay.room_members m where m.partner_id is null and position('~' in m.member) > 1
        and relay.room_member_partner(m.member) in (v_p.partner_id, v_n.partner_id)
      union select l.room_id from relay.room_card_log l where l.ai_partner = v_n.partner_id
      union select q.room_id from relay.room_card_requests q where q.ai_partner = v_n.partner_id)
    order by r.id for update;
  update relay.room_members m set partner_id = relay.room_member_partner(m.member)
   where m.partner_id is null and position('~' in m.member) > 1
     and relay.room_member_partner(m.member) in (v_p.partner_id, v_n.partner_id);
  perform 1 from relay.ai_cards c
   where c.ai_partner in (v_p.partner_id, v_n.partner_id)
     and c.user_id in (select o.user_id from relay.ai_cards o where o.ai_partner = v_n.partner_id)
   order by c.ai_partner, c.user_id for update;
  update relay.room_members set partner_id = v_p.partner_id where partner_id = v_n.partner_id and member not like '~%';
  update relay.ai_cards c
     set ask_cards = greatest(c.ask_cards, o.ask_cards), exec_cards = greatest(c.exec_cards, o.exec_cards), updated_at = now()
    from relay.ai_cards o
   where c.ai_partner = v_p.partner_id and o.ai_partner = v_n.partner_id and o.user_id = c.user_id;
  delete from relay.ai_cards o
   where o.ai_partner = v_n.partner_id
     and exists (select 1 from relay.ai_cards c where c.ai_partner = v_p.partner_id and c.user_id = o.user_id);
  update relay.ai_cards set ai_partner = v_p.partner_id where ai_partner = v_n.partner_id;
  update relay.room_card_log l set ai_partner = v_p.partner_id
   where l.ai_partner = v_n.partner_id
     and not exists (select 1 from relay.room_card_log k
                      where k.ai_partner = v_p.partner_id and k.action = l.action and l.action in ('use', 'short', 'refund')
                        and k.room_id = l.room_id and k.seq = l.seq and (l.action <> 'use' or k.card = l.card));
  update relay.room_card_requests q set status = 'cancelled', decided_at = coalesce(q.decided_at, now())
   where q.ai_partner = v_n.partner_id and q.status = 'pending'
     and exists (select 1 from relay.room_card_requests k where k.ai_partner = v_p.partner_id and k.room_id = q.room_id and k.seq = q.seq);
  update relay.room_card_requests q set ai_partner = v_p.partner_id
   where q.ai_partner = v_n.partner_id
     and not exists (select 1 from relay.room_card_requests k where k.ai_partner = v_p.partner_id and k.room_id = q.room_id and k.seq = q.seq);
  update relay.room_wakes set partner_id = v_p.partner_id where partner_id = v_n.partner_id;
  delete from relay.partners where partner_id = v_n.partner_id;

  if v_p.current_name is not null and v_p.node = p_node and v_p.current_name <> p_name then
    insert into relay.partner_names (partner_id, name) values (v_p.partner_id, v_p.current_name);
  end if;
  update relay.partners
    set node = p_node, tenant_id = v_n.tenant_id, current_name = p_name, current_session = v_n.current_session,
        engine = coalesce(v_n.engine, engine), model = coalesce(v_n.model, model), updated_at = now()
    where partner_id = v_p.partner_id;
  perform relay.partner_rooms_rekey(v_p.partner_id);
  insert into relay.partner_handovers (partner_id, from_node, from_name, to_node, to_name, by_user, replaced_id)
    values (v_p.partner_id, v_p.node, v_p.current_name, p_node, p_name, p_user, v_n.partner_id);
  return jsonb_build_object('ok', true, 'partner_id', v_p.partner_id);
end;
$function$;
revoke all on function public.asn_relay_partner_succeed(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_succeed(uuid, text, text, text, text) to service_role;

commit;
