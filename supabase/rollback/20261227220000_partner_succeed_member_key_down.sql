begin;

set local lock_timeout = '5s';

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
  for r in select m.room_id, m.display_name from relay.room_members m where m.member = v_old order by m.room_id for update loop
    if exists (select 1 from relay.room_members x where x.room_id = r.room_id and x.member = v_new) then
      v_conflicts := v_conflicts + 1;
      continue;
    end if;
    update relay.room_members
      set member = v_new,
          display_name = case when nullif(btrim(r.display_name), '') is null or r.display_name = p_from then p_to else r.display_name end
      where room_id = r.room_id and member = v_old;
    update relay.room_messages set from_member = v_new where room_id = r.room_id and from_member = v_old;
    update relay.room_messages set mentions = array_replace(mentions, v_old, v_new) where room_id = r.room_id and v_old = any(mentions);
    update relay.room_messages set suppressed = array_replace(suppressed, v_old, v_new) where room_id = r.room_id and v_old = any(suppressed);
    update relay.room_wakes set target = v_new where room_id = r.room_id and target = v_old;
    update relay.room_messages set wake_info = (select jsonb_agg(case when e.v->>'m' = v_old then jsonb_set(e.v, '{m}', to_jsonb(v_new)) else e.v end order by e.ord) from jsonb_array_elements(wake_info) with ordinality as e(v, ord)) where room_id = r.room_id and jsonb_typeof(wake_info) = 'array' and wake_info @> jsonb_build_array(jsonb_build_object('m', v_old));
    update relay.room_confirms set requester = v_new where room_id = r.room_id and requester = v_old;
    update relay.room_pins set updated_by = v_new where room_id = r.room_id and updated_by = v_old;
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
  perform 1 from relay.rooms r where r.id in (
      select m.room_id from relay.room_members m where m.partner_id = v_n.partner_id
      union select l.room_id from relay.room_card_log l where l.ai_partner = v_n.partner_id
      union select q.room_id from relay.room_card_requests q where q.ai_partner = v_n.partner_id)
    order by r.id for update;
  perform 1 from relay.ai_cards c
   where c.ai_partner in (v_p.partner_id, v_n.partner_id)
     and c.user_id in (select o.user_id from relay.ai_cards o where o.ai_partner = v_n.partner_id)
   order by c.ai_partner, c.user_id for update;
  with kept_prev as (
    select distinct on (o.room_id) o.* from relay.room_members o
     where o.partner_id = v_p.partner_id
       and o.room_id in (select k.room_id from relay.room_members k where k.partner_id = v_n.partner_id)
     order by o.room_id, o.left_at is not null, o.joined_at, o.member
  ), merged as (
    update relay.room_members b
       set partner_id = v_p.partner_id,
           role = case when a.role = 'owner' then a.role else b.role end,
           joined_at = least(b.joined_at, a.joined_at),
           left_at = case when b.left_at is null or a.left_at is null then null else greatest(b.left_at, a.left_at) end,
           read_seq = greatest(b.read_seq, a.read_seq),
           visible_from_seq = least(b.visible_from_seq, a.visible_from_seq),
           invited_by = case when b.perm is null then a.invited_by else b.invited_by end,
           perm = case when b.perm is null then a.perm else b.perm end,
           ai_note = case when b.perm is null then a.ai_note else b.ai_note end,
           consent_at = case when b.perm is null then a.consent_at else b.consent_at end,
           consent_by = case when b.perm is null then a.consent_by else b.consent_by end,
           consent_version = case when b.perm is null then a.consent_version else b.consent_version end
      from kept_prev a
     where b.room_id = a.room_id and b.partner_id = v_n.partner_id
    returning b.room_id, b.member
  ), gone as (
    delete from relay.room_members d using merged
     where d.room_id = merged.room_id and d.partner_id = v_p.partner_id and d.member <> merged.member
    returning d.room_id, d.member as old_key, merged.member as new_key
  ), moved_requests as (
    update relay.room_card_requests q set requester = gone.new_key
      from gone
     where q.room_id = gone.room_id and q.requester = gone.old_key and q.status = 'pending'
    returning q.id
  )
  update relay.room_confirms c set requester = gone.new_key
    from gone
   where c.room_id = gone.room_id and c.requester = gone.old_key and c.status = 'pending';
  update relay.room_members set partner_id = v_p.partner_id where partner_id = v_n.partner_id;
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
                      where k.ai_partner = v_p.partner_id and k.action = 'use' and l.action = 'use'
                        and k.room_id = l.room_id and k.seq = l.seq and k.card = l.card);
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
  insert into relay.partner_handovers (partner_id, from_node, from_name, to_node, to_name, by_user, replaced_id)
    values (v_p.partner_id, v_p.node, v_p.current_name, p_node, p_name, p_user, v_n.partner_id);
  return jsonb_build_object('ok', true, 'partner_id', v_p.partner_id);
end;
$function$;
revoke all on function public.asn_relay_partner_succeed(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_succeed(uuid, text, text, text, text) to service_role;

drop function if exists relay.partner_rooms_rekey(text);
drop function if exists relay.room_member_key_move(text, text, text);

commit;
