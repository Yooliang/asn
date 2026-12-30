begin;

create or replace function public.asn_relay_line_push_claim(p_room text, p_seq bigint, p_day_max integer)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_seq bigint := p_seq;
  v_from text;
  r record;
  v_prev bigint;
  v_ok boolean;
  v_id bigint;
  v_out jsonb := '[]'::jsonb;
begin
  if p_room is null or p_seq < 1 or p_day_max is null or p_day_max < 1 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if v_seq is null then
    select max(m.seq) into v_seq from relay.room_messages m where m.room_id = p_room and not m.is_seed;
  end if;
  select m.from_member into v_from
    from relay.room_messages m join relay.rooms rr on rr.id = m.room_id
   where m.room_id = p_room and m.seq = v_seq and not m.is_seed and rr.archived_at is null and rr.kind = 'group';
  if not found then
    return jsonb_build_object('targets', v_out);
  end if;
  for r in
    select distinct on (u.user_id) u.user_id, li.line_user_id, rm.read_seq
      from relay.room_members rm
      join relay.rooms rr on rr.id = rm.room_id
      cross join lateral (
        select case when rm.member like '~u:%' then substr(rm.member, 4)::uuid
                    else (select t.owner_user from relay.tenants t where t.id = rr.tenant_id) end user_id
      ) u
      join relay.line_identities li on li.user_id = u.user_id
     where rm.room_id = p_room and rm.left_at is null and (rm.member like '~u:%' or rm.member = '~owner')
       and v_from <> '~u:' || u.user_id::text
       and not (v_from = '~owner' and u.user_id = (select t.owner_user from relay.tenants t where t.id = rr.tenant_id))
       and not exists (select 1 from relay.tenants me where me.owner_user = u.user_id and me.status <> 'active')
     order by u.user_id, rm.read_seq desc
  loop
    if r.read_seq >= v_seq then
      continue;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('asn_line_push:' || r.user_id::text, 0));
    if (select count(*) from relay.line_push_log l
         where l.user_id = r.user_id and l.at > now() - interval '24 hours' and l.result in ('pending', 'sent', 'failed')) >= p_day_max then
      continue;
    end if;
    v_prev := null;
    select s.pushed_seq into v_prev from relay.line_push_state s where s.room_id = p_room and s.user_id = r.user_id;
    insert into relay.line_push_state as s (room_id, user_id, pushed_seq) values (p_room, r.user_id, v_seq)
      on conflict (room_id, user_id) do update set pushed_seq = excluded.pushed_seq, pushed_at = now()
      where s.pushed_seq <= r.read_seq and s.pushed_seq < excluded.pushed_seq
      returning true into v_ok;
    if v_ok is null then
      continue;
    end if;
    v_ok := null;
    insert into relay.line_push_log (user_id, room_id, seq, prev_seq) values (r.user_id, p_room, v_seq, v_prev) returning id into v_id;
    v_out := v_out || jsonb_build_array(jsonb_build_object('id', v_id, 'to', r.line_user_id));
  end loop;
  return jsonb_build_object('targets', v_out);
end;
$function$;
revoke all on function public.asn_relay_line_push_claim(text, bigint, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_line_push_claim(text, bigint, integer) to service_role;

commit;
