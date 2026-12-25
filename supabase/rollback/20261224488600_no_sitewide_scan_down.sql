begin;

CREATE OR REPLACE FUNCTION public.asn_relay_group_list(p_node text, p_owner boolean, p_signed_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_out jsonb;
  v_t uuid := relay.node_tenant(p_node);
  v_u uuid := relay.signed_user(p_node, p_signed_user);
begin
  if p_owner and not relay.room_actor_is_owner(p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'name', r.name, 'created_at', r.created_at, 'last_seq', r.last_seq, 'auto_prefixes', to_jsonb(r.auto_prefixes),
    'last_at', lm.at, 'last_from', relay.room_ext_key(r.id, lm.from_member, v_t, r.tenant_id),
    'last_from_name', case when lm.from_member is null then null else relay.room_display_name(r.id, lm.from_member) end,
    'last_from_kind', lm.from_kind,
    'last_body', left(lm.body, 120),
    'external', relay.room_has_external(r.id),
    'is_host', v_u is not null and relay.room_host(r.id) = v_u,
    'mine', (select coalesce(jsonb_agg(jsonb_build_object(
        'member', rm.member, 'read_seq', rm.read_seq,
        'unread', (select count(*) from relay.room_messages m
                   where m.room_id = r.id and m.seq > greatest(rm.read_seq, rm.visible_from_seq) and m.from_member <> rm.member
                     and not m.is_seed and m.from_kind is distinct from 'system')
      ) || jsonb_strip_nulls(jsonb_build_object('partner_id', coalesce(rm.partner_id, relay.room_member_partner(rm.member)))) order by rm.member), '[]'::jsonb)
      from relay.room_members rm
      where rm.room_id = r.id and rm.left_at is null
        and relay.room_member_is_mine(rm.member, p_node, p_owner, v_u, r.tenant_id, v_t)),
    'members', relay.room_members_view(r.id, v_t)
  ) order by coalesce(lm.at, r.created_at) desc), '[]'::jsonb)
  into v_out
  from relay.rooms r
  left join lateral (
    select m.at, m.from_member, m.body, m.from_kind from relay.room_messages m
    where m.room_id = r.id
      and m.seq > coalesce((select min(rm.visible_from_seq) from relay.room_members rm
                            where rm.room_id = r.id and rm.left_at is null
                              and relay.room_member_is_mine(rm.member, p_node, p_owner, v_u, r.tenant_id, v_t)), 0)
    order by m.seq desc limit 1
  ) lm on true
  where r.archived_at is null
    and exists (
      select 1 from relay.room_members rm
      where rm.room_id = r.id and rm.left_at is null
        and relay.room_member_is_mine(rm.member, p_node, p_owner, v_u, r.tenant_id, v_t)
    );
  return jsonb_build_object('rooms', relay.rooms_members_with_quota(p_node, v_out))
    || case when v_u is null or p_owner then '{}'::jsonb else jsonb_build_object('left_rooms', (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'left_at', x.left_at) order by x.left_at desc), '[]'::jsonb)
      from (
        select r.id, coalesce(rm.left_name, r.name) as name, rm.left_at
        from relay.room_members rm join relay.rooms r on r.id = rm.room_id
        where rm.member = '~u:' || v_u::text and rm.left_at is not null
        order by rm.left_at desc
        limit 20
      ) x)) end;
end;
$function$;

drop function if exists relay.member_room_ids(text, boolean, uuid, uuid);
drop index if exists relay.nodes_prev_key_idx;
drop index if exists relay.nodes_owner_text_idx;
drop index if exists relay.tenants_owner_text_idx;
drop index if exists relay.rooms_created_by_user_idx;
drop index if exists relay.room_members_member_idx;
drop index if exists relay.room_members_auto_idx;
drop index if exists relay.rooms_auto_idx;

commit;
