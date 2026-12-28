begin;

create or replace function relay.room_display_label(p_room text, p_member text, p_reader uuid, p_rt uuid, p_ai boolean)
 returns text language sql stable security definer set search_path to ''
as $function$
  select case
    when not p_ai then relay.room_display_name(p_room, p_member)
    when relay.member_tenant(p_member, p_rt) is not distinct from p_reader then
      relay.room_display_name(p_room, p_member) || coalesce((
        select '（' || nullif(btrim(n.name), '') || '）' from relay.nodes n
        where p_member not like '~%' and n.id = split_part(p_member, '~', 1)
          and nullif(btrim(n.name), '') is distinct from relay.room_display_name(p_room, p_member)), '')
    else relay.room_display_name(p_room, p_member) || '（' || coalesce(relay.room_owner_name(p_member, p_rt), '?') || '）'
  end;
$function$;
revoke all on function relay.room_display_label(text, text, uuid, uuid, boolean) from public, anon, authenticated;

create or replace function relay.room_members_view(p_room text, p_reader uuid)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  with mem as materialized (
    select m.member, m.member_ref, m.role, m.joined_at, m.joined_via, m.allow_others,
           coalesce(m.partner_id, relay.room_member_partner(m.member)) as pid,
           m.member = '~owner' or m.member like '~u:%' as human,
           split_part(m.member, '~', 1) as node,
           relay.member_tenant(m.member, r.tenant_id) as mt,
           relay.room_display_name(p_room, m.member) as name
    from relay.room_members m
    join relay.rooms r on r.id = m.room_id
    where m.room_id = p_room and m.left_at is null
  ), nod as materialized (
    select n.id, n.kind, n.role, nullif(btrim(n.name), '') as name,
           n.status = 'active' and coalesce(case
             when exists (select 1 from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window())
               then relay.node_cap_fresh(n.id, 'room_perm')
             else (n.caps ->> 'room_perm') ~ '^([1-9]|[1-9][0-9])$' end, false) as room_perm
    from relay.nodes n
    where n.id in (select k.node from mem k)
  ), named as (
    select k.*, n.kind as nkind, n.role as nrole, n.name as nname, n.room_perm, t.owner_name,
           k.mt is not distinct from p_reader as mine,
           k.name || '（' || coalesce(t.owner_name, '?') || '）' as owned
    from mem k
    left join nod n on n.id = k.node
    left join relay.tenants t on t.id = k.mt
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'key', case when x.mine then x.member else 'x:' || x.member_ref::text end,
      'name', x.name,
      'role', x.role,
      'kind', case when x.mine then case when x.human then 'owner' when position('~' in x.member) > 0 then 'window' else coalesce(x.nkind, 'other') end
                   when x.human then 'human' else 'ai' end,
      'member_kind', case when x.human then 'human' else 'ai' end,
      'owner_name', x.owner_name,
      'label', case when x.human then x.name else x.owned end,
      'display_label', case when x.human then x.name when not x.mine then x.owned
                            when x.nname is distinct from x.name then x.name || coalesce('（' || x.nname || '）', '') else x.name end,
      'allow_others', case when not x.human then x.allow_others end,
      'mine', x.mine)
    || relay.room_member_presence(x.member)
    || coalesce(relay.partner_status_of(x.pid), '{}'::jsonb)
    || case when x.mine then jsonb_build_object('node_role', case when x.human then 'owner' else coalesce(x.nrole, 'member') end, 'joined_via', x.joined_via)
              || jsonb_strip_nulls(jsonb_build_object('partner_id', x.pid)) else '{}'::jsonb end
    || jsonb_strip_nulls(jsonb_build_object('room_perm', case when not x.human then coalesce(x.room_perm, false) end))
    order by x.joined_at, x.member), '[]'::jsonb)
  from named x;
$function$;

create or replace function relay.wake_view(p_room text, p_info jsonb, p_reader uuid, p_rt uuid)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select case when p_info is null or jsonb_typeof(p_info) <> 'array' then null else coalesce((
    select jsonb_agg(jsonb_build_object(
        'key', relay.room_ext_key(p_room, rm.member, p_reader, p_rt),
        'label', relay.room_display_name(p_room, rm.member)
                 || case when relay.member_tenant(rm.member, p_rt) is distinct from p_reader
                         then '（' || coalesce(relay.room_owner_name(rm.member, p_rt), '?') || '）' else '' end,
        'rank', (e.v->>'rank')::int,
        'hold', (e.v->>'hold') = 'true'
      ) || case when coalesce(e.v->>'lim', 'false') = 'true' then jsonb_build_object('limited', true) else '{}'::jsonb end
      order by ((e.v->>'hold') = 'true'), (e.v->>'rank')::int, e.ord)
    from jsonb_array_elements(p_info) with ordinality as e(v, ord)
    join relay.room_members rm on rm.room_id = p_room and rm.left_at is null and rm.member = e.v->>'m'
  ), '[]'::jsonb) end;
$function$;
revoke all on function relay.wake_view(text, jsonb, uuid, uuid) from public, anon, authenticated;

drop function if exists relay.room_label_no(text, text, uuid, uuid, text, text);
drop function if exists relay.room_label_numbered(text, text, integer, boolean);
drop function if exists relay.room_label_base(text, text, uuid, uuid, boolean);
drop trigger if exists room_members_first_joined on relay.room_members;
drop function if exists relay.room_members_first_joined();

commit;
