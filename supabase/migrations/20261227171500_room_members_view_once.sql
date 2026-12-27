begin;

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

commit;
