begin;

create or replace function relay.room_wake_filter(p_room text, p_sender_tenant uuid, p_room_tenant uuid, p_mentions text[], p_sender text, p_ask_default integer, p_exec_default integer)
 returns text[]
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  k text;
  v_out text[] := '{}';
  v_pid text;
  v_owner uuid;
  v_user uuid;
  v_left jsonb;
  v_total integer;
  v_since timestamptz;
  v_used integer;
begin
  foreach k in array coalesce(p_mentions, '{}') loop
    if k = '~owner' or k like '~u:%' then continue; end if;
    if relay.member_tenant(k, p_room_tenant) is not distinct from p_sender_tenant then continue; end if;
    v_pid := null;
    v_total := null;
    if p_sender ~ '^~u:[0-9a-f-]{36}$' and p_ask_default is not null and p_exec_default is not null
       and p_ask_default >= 0 and p_exec_default >= 0 and position('~' in k) > 1 then
      select coalesce(m.partner_id, relay.room_member_partner(m.member)) into v_pid
        from relay.room_members m where m.room_id = p_room and m.member = k and m.left_at is null;
      v_owner := relay.ai_owner(split_part(k, '~', 1));
      v_user := substr(p_sender, 4)::uuid;
      if v_pid is not null and v_owner is not null and v_owner <> v_user then
        perform 1 from relay.rooms r where r.id = p_room for update;
        perform pg_advisory_xact_lock(hashtextextended(v_pid || ':' || p_sender, 0));
        perform 1 from relay.ai_cards c where c.ai_partner = v_pid and c.user_id = v_user for update;
        v_left := relay.ai_card_left(v_pid, split_part(k, '~', 1), v_user);
        v_total := coalesce((v_left->>'ask')::integer, p_ask_default) + coalesce((v_left->>'exec')::integer, p_exec_default);
      end if;
    end if;
    if v_total is not null then
      select max(l.at) into v_since from relay.room_card_log l
       where l.member = p_sender and l.ai_partner = v_pid and l.action in ('use', 'grant', 'set');
      select count(*) into v_used from relay.room_wakes w
       where w.card and w.from_member = p_sender and w.partner_id = v_pid and w.at > greatest(v_since, now() - interval '1 hour');
      if v_used >= v_total then
        v_out := v_out || k;
      else
        insert into relay.room_wakes (room_id, target, from_tenant, from_member, card, partner_id)
          values (p_room, k, p_sender_tenant, p_sender, true, v_pid);
      end if;
      continue;
    end if;
    if (select count(*) from relay.room_wakes w where w.target = k and w.room_id = p_room and not w.card and w.at > now() - interval '1 hour') >= 10
       or (select count(*) from relay.room_wakes w where w.target = k and not w.card and w.at > now() - interval '1 hour') >= 30 then
      v_out := v_out || k;
    else
      insert into relay.room_wakes (room_id, target, from_tenant) values (p_room, k, p_sender_tenant);
    end if;
  end loop;
  return v_out;
end;
$function$;
revoke all on function relay.room_wake_filter(text, uuid, uuid, text[], text, integer, integer) from public, anon, authenticated;

commit;
