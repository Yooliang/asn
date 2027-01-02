begin;

set local lock_timeout = '5s';

alter table relay.room_members add column if not exists first_joined_at timestamptz;

create or replace function relay.room_members_first_joined()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  if new.joined_at > old.joined_at then
    new.first_joined_at := coalesce(old.first_joined_at, old.joined_at);
  end if;
  return new;
end;
$function$;
revoke all on function relay.room_members_first_joined() from public, anon, authenticated;

drop trigger if exists room_members_first_joined on relay.room_members;
create trigger room_members_first_joined before update of joined_at on relay.room_members
  for each row execute function relay.room_members_first_joined();

create or replace function relay.room_label_base(p_room text, p_member text, p_reader uuid, p_rt uuid, p_ai boolean)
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
revoke all on function relay.room_label_base(text, text, uuid, uuid, boolean) from public, anon, authenticated;

create or replace function relay.room_label_numbered(p_shown text, p_label text, p_no integer, p_human boolean)
 returns text language sql immutable set search_path to ''
as $function$
  select case
    when p_no < 2 then p_label
    when p_human then p_label || '（' || p_no || '）'
    else p_shown || '#' || p_no || substr(p_label, char_length(p_shown) + 1)
  end;
$function$;
revoke all on function relay.room_label_numbered(text, text, integer, boolean) from public, anon, authenticated;

create or replace function relay.room_label_no(p_room text, p_member text, p_reader uuid, p_rt uuid, p_shown text, p_label text)
 returns integer language sql stable security definer set search_path to ''
as $function$
  select 1 + count(*)::integer
  from relay.room_members me
  join relay.room_members o on o.room_id = me.room_id and o.member <> me.member
   and (o.member = '~owner' or o.member like '~u:%') = (me.member = '~owner' or me.member like '~u:%')
   and (least(o.first_joined_at, o.joined_at), o.member) < (least(me.first_joined_at, me.joined_at), me.member)
  where me.room_id = p_room and me.member = p_member
    and case when lower(coalesce(nullif(btrim(o.display_name), ''), case
          when o.member = '~owner' or o.member like '~u:%' then
            coalesce((select t.owner_name from relay.tenants t where t.id = relay.member_tenant(o.member, p_rt)), '帳號擁有者')
          when position('~' in o.member) > 0 then substr(o.member, position('~' in o.member) + 1)
          else coalesce((select n.name from relay.nodes n where n.id = o.member), o.member) end)) = lower(p_shown)
        then lower(relay.room_label_base(p_room, o.member, p_reader, p_rt, not (o.member = '~owner' or o.member like '~u:%'))) = lower(p_label)
        else false end;
$function$;
revoke all on function relay.room_label_no(text, text, uuid, uuid, text, text) from public, anon, authenticated;

create or replace function relay.room_display_label(p_room text, p_member text, p_reader uuid, p_rt uuid, p_ai boolean)
 returns text language sql stable security definer set search_path to ''
as $function$
  select case when p_ai = (p_member = '~owner' or p_member like '~u:%') then b.label
              else relay.room_label_numbered(b.shown, b.label, relay.room_label_no(p_room, p_member, p_reader, p_rt, b.shown, b.label), not p_ai) end
  from (select relay.room_display_name(p_room, p_member) as shown, relay.room_label_base(p_room, p_member, p_reader, p_rt, p_ai) as label offset 0) b;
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
           m.left_at is null as here, least(m.first_joined_at, m.joined_at) as since,
           case when m.left_at is null then coalesce(m.partner_id, relay.room_member_partner(m.member)) end as pid,
           m.member = '~owner' or m.member like '~u:%' as human,
           split_part(m.member, '~', 1) as node,
           relay.member_tenant(m.member, r.tenant_id) as mt,
           relay.room_display_name(p_room, m.member) as name
    from relay.room_members m
    join relay.rooms r on r.id = m.room_id
    where m.room_id = p_room
      and (m.left_at is null or m.member = '~owner' or m.member like '~u:%' or position('~' in m.member) = 0
           or lower(coalesce(nullif(btrim(m.display_name), ''), substr(m.member, position('~' in m.member) + 1))) in (
             select lower(coalesce(nullif(btrim(c.display_name), ''), substr(c.member, position('~' in c.member) + 1)))
             from relay.room_members c where c.room_id = p_room and c.left_at is null))
  ), nod as materialized (
    select n.id, n.kind, n.role, nullif(btrim(n.name), '') as name,
           case when n.id in (select h.node from mem h where h.here) then n.status = 'active' and coalesce(case
             when exists (select 1 from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window())
               then relay.node_cap_fresh(n.id, 'room_perm')
             else (n.caps ->> 'room_perm') ~ '^([1-9]|[1-9][0-9])$' end, false) end as room_perm
    from relay.nodes n
    where n.id in (select k.node from mem k)
  ), named as (
    select k.*, n.kind as nkind, n.role as nrole, n.name as nname, n.room_perm, t.owner_name,
           k.mt is not distinct from p_reader as mine,
           k.name || '（' || coalesce(t.owner_name, '?') || '）' as owned
    from mem k
    left join nod n on n.id = k.node
    left join relay.tenants t on t.id = k.mt
  ), based as (
    select k.*, case when k.human then k.name when not k.mine then k.owned
                     when k.nname is distinct from k.name then k.name || coalesce('（' || k.nname || '）', '') else k.name end as base
    from named k
  ), numbered as (
    select k.*, row_number() over (partition by k.human, lower(k.base) order by k.since, k.member)::integer as no
    from based k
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
      'display_label', relay.room_label_numbered(x.name, x.base, x.no, x.human),
      'allow_others', case when not x.human then x.allow_others end,
      'mine', x.mine)
    || relay.room_member_presence(x.member)
    || coalesce(relay.partner_status_of(x.pid), '{}'::jsonb)
    || case when x.mine then jsonb_build_object('node_role', case when x.human then 'owner' else coalesce(x.nrole, 'member') end, 'joined_via', x.joined_via)
              || jsonb_strip_nulls(jsonb_build_object('partner_id', x.pid)) else '{}'::jsonb end
    || jsonb_strip_nulls(jsonb_build_object('room_perm', case when not x.human then coalesce(x.room_perm, false) end))
    order by x.joined_at, x.member), '[]'::jsonb)
  from numbered x
  where x.here;
$function$;

create or replace function relay.wake_view(p_room text, p_info jsonb, p_reader uuid, p_rt uuid)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select case when p_info is null or jsonb_typeof(p_info) <> 'array' then null else coalesce((
    select jsonb_agg(jsonb_build_object(
        'key', relay.room_ext_key(p_room, rm.member, p_reader, p_rt),
        'label', case when relay.member_tenant(rm.member, p_rt) is distinct from p_reader
                        or exists (select 1 from relay.room_members o where o.room_id = p_room and o.left_at is null and o.member <> rm.member and o.member not like '~%'
                                     and lower(coalesce(nullif(btrim(o.display_name), ''), substr(o.member, position('~' in o.member) + 1))) = lower(relay.room_display_name(p_room, rm.member)))
                      then relay.room_display_label(p_room, rm.member, p_reader, p_rt, true) else relay.room_display_name(p_room, rm.member) end,
        'rank', (e.v->>'rank')::int,
        'hold', (e.v->>'hold') = 'true'
      ) || case when coalesce(e.v->>'lim', 'false') = 'true' then jsonb_build_object('limited', true) else '{}'::jsonb end
      order by ((e.v->>'hold') = 'true'), (e.v->>'rank')::int, e.ord)
    from jsonb_array_elements(p_info) with ordinality as e(v, ord)
    join relay.room_members rm on rm.room_id = p_room and rm.left_at is null and rm.member = e.v->>'m'
  ), '[]'::jsonb) end;
$function$;
revoke all on function relay.wake_view(text, jsonb, uuid, uuid) from public, anon, authenticated;

commit;
