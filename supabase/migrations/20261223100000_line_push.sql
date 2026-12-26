begin;

create table if not exists relay.line_push_state (
  room_id text not null references relay.rooms (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  pushed_seq bigint not null,
  pushed_at timestamptz not null default now(),
  constraint line_push_state_pkey primary key (room_id, user_id)
);
alter table relay.line_push_state enable row level security;
revoke all on relay.line_push_state from public, anon, authenticated;

create table if not exists relay.line_push_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  room_id text not null references relay.rooms (id) on delete cascade,
  seq bigint not null,
  at timestamptz not null default now(),
  result text not null default 'pending',
  error text,
  constraint line_push_log_result_check check (result in ('pending', 'sent', 'failed', 'quota')),
  constraint line_push_log_error_check check (error is null or char_length(error) <= 40)
);
create index if not exists line_push_log_user_at_idx on relay.line_push_log (user_id, at);
alter table relay.line_push_log enable row level security;
revoke all on relay.line_push_log from public, anon, authenticated;

create or replace function public.asn_relay_line_push_claim(p_room text, p_seq bigint, p_day_max integer)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_from text;
  r record;
  v_ok boolean;
  v_id bigint;
  v_out jsonb := '[]'::jsonb;
begin
  if p_room is null or p_seq is null or p_seq < 1 or p_day_max is null or p_day_max < 1 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select m.from_member into v_from
    from relay.room_messages m join relay.rooms rr on rr.id = m.room_id
   where m.room_id = p_room and m.seq = p_seq and not m.is_seed and rr.archived_at is null;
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
     order by u.user_id, rm.read_seq desc
  loop
    if (select count(*) from relay.line_push_log l
         where l.user_id = r.user_id and l.at > now() - interval '1 day' and l.result in ('pending', 'sent')) >= p_day_max then
      continue;
    end if;
    insert into relay.line_push_state as s (room_id, user_id, pushed_seq) values (p_room, r.user_id, p_seq)
      on conflict (room_id, user_id) do update set pushed_seq = excluded.pushed_seq, pushed_at = now()
      where s.pushed_seq <= r.read_seq and s.pushed_seq < excluded.pushed_seq
      returning true into v_ok;
    if v_ok is null then
      continue;
    end if;
    v_ok := null;
    insert into relay.line_push_log (user_id, room_id, seq) values (r.user_id, p_room, p_seq) returning id into v_id;
    v_out := v_out || jsonb_build_array(jsonb_build_object('id', v_id, 'to', r.line_user_id));
  end loop;
  return jsonb_build_object('targets', v_out);
end;
$function$;

create or replace function public.asn_relay_line_push_result(p_id bigint, p_result text, p_error text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if p_id is null or p_result is null or p_result not in ('sent', 'failed', 'quota')
     or (p_error is not null and char_length(p_error) > 40) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.line_push_log set result = p_result, error = p_error where id = p_id and result = 'pending';
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.asn_relay_line_push_claim(text, bigint, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_line_push_claim(text, bigint, integer) to service_role;
revoke all on function public.asn_relay_line_push_result(bigint, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_line_push_result(bigint, text, text) to service_role;

commit;
