begin;

alter table relay.partners add column if not exists status_text text;
alter table relay.partners add column if not exists status_at timestamptz;

create or replace function public.asn_relay_partner_status(p_node text, p_partner_id text, p_text text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_text text := nullif(btrim(coalesce(p_text, '')), '');
  v_at timestamptz;
begin
  if p_node is null or p_node = '' or p_partner_id is null or p_partner_id !~ '^p_[0-9a-f]{20}$' or char_length(v_text) > 60 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.partners p
     set status_text = v_text, status_at = case when v_text is null then null else now() end
    from relay.nodes n
   where p.partner_id = p_partner_id and p.node = p_node and n.id = p.node and n.status = 'active'
     and relay.partner_name_on(p_node, p.partner_id) is not null
  returning p.status_at into v_at;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  return jsonb_build_object('partner_id', p_partner_id, 'status_at', v_at);
end;
$function$;

revoke all on function public.asn_relay_partner_status(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_status(text, text, text) to service_role;

create or replace function relay.partner_status_of(p_partner text)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object('status_text', p.status_text, 'status_at', p.status_at)
    from relay.partners p
   where p.partner_id = p_partner and p.status_text is not null and p.status_at > now() - interval '24 hours';
$function$;

revoke all on function relay.partner_status_of(text) from public, anon, authenticated;

create or replace function public.asn_relay_partner_statuses(p_node text)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select coalesce(jsonb_object_agg(p.partner_id, relay.partner_status_of(p.partner_id)), '{}'::jsonb)
    from relay.nodes me
    join relay.nodes n on n.tenant_id = me.tenant_id
    join relay.partners p on p.node = n.id
   where me.id = p_node and p.status_text is not null and p.status_at > now() - interval '24 hours';
$function$;

revoke all on function public.asn_relay_partner_statuses(text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_statuses(text) to service_role;

create or replace function relay.room_members_view(p_room text, p_reader uuid)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select coalesce(jsonb_agg(
    case when x.mt is not distinct from p_reader then jsonb_build_object(
      'key', x.member,
      'name', relay.room_display_name(p_room, x.member),
      'role', x.role,
      'kind', case when x.member = '~owner' or x.member like '~u:%' then 'owner'
                   when position('~' in x.member) > 0 then 'window'
                   else coalesce(x.nkind, 'other') end,
      'node_role', case when x.member = '~owner' or x.member like '~u:%' then 'owner' else coalesce(x.nrole, 'member') end,
      'joined_via', x.joined_via,
      'member_kind', case when x.member = '~owner' or x.member like '~u:%' then 'human' else 'ai' end,
      'owner_name', relay.room_owner_name(x.member, x.rt),
      'label', case when x.member = '~owner' or x.member like '~u:%' then relay.room_display_name(p_room, x.member)
                    else relay.room_display_name(p_room, x.member) || '（' || coalesce(relay.room_owner_name(x.member, x.rt), '?') || '）' end,
      'display_label', relay.room_display_label(p_room, x.member, p_reader, x.rt, not (x.member = '~owner' or x.member like '~u:%')),
      'allow_others', case when x.member = '~owner' or x.member like '~u:%' then null else x.allow_others end,
      'mine', true) || relay.room_member_presence(x.member) || coalesce(relay.partner_status_of(x.pid), '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object('partner_id', x.pid)) || jsonb_strip_nulls(jsonb_build_object('room_perm', case when x.member = '~owner' or x.member like '~u:%' then null else coalesce((select case when exists (select 1 from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window()) then relay.node_cap_fresh(n.id, 'room_perm') else (n.caps ->> 'room_perm') ~ '^([1-9]|[1-9][0-9])$' end from relay.nodes n where n.id = split_part(x.member, '~', 1) and n.status = 'active'), false) end))
    else jsonb_build_object(
      'key', 'x:' || x.member_ref::text,
      'name', relay.room_display_name(p_room, x.member),
      'role', x.role,
      'kind', case when x.member = '~owner' or x.member like '~u:%' then 'human' else 'ai' end,
      'member_kind', case when x.member = '~owner' or x.member like '~u:%' then 'human' else 'ai' end,
      'owner_name', relay.room_owner_name(x.member, x.rt),
      'label', case when x.member = '~owner' or x.member like '~u:%' then relay.room_display_name(p_room, x.member)
                    else relay.room_display_name(p_room, x.member) || '（' || coalesce(relay.room_owner_name(x.member, x.rt), '?') || '）' end,
      'display_label', relay.room_display_label(p_room, x.member, p_reader, x.rt, not (x.member = '~owner' or x.member like '~u:%')),
      'allow_others', case when x.member = '~owner' or x.member like '~u:%' then null else x.allow_others end,
      'mine', false) || relay.room_member_presence(x.member) || coalesce(relay.partner_status_of(x.pid), '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object('room_perm', case when x.member = '~owner' or x.member like '~u:%' then null else coalesce((select case when exists (select 1 from relay.asn_presence p where p.node = n.id and p.updated_at > now() - relay.online_window()) then relay.node_cap_fresh(n.id, 'room_perm') else (n.caps ->> 'room_perm') ~ '^([1-9]|[1-9][0-9])$' end from relay.nodes n where n.id = split_part(x.member, '~', 1) and n.status = 'active'), false) end))
    end order by x.joined_at, x.member), '[]'::jsonb)
  from (
    select m.member, m.member_ref, m.role, m.joined_at, m.joined_via, r.tenant_id as rt,
           relay.member_tenant(m.member, r.tenant_id) as mt, n.kind as nkind, n.role as nrole, m.allow_others,
           coalesce(m.partner_id, relay.room_member_partner(m.member)) as pid
    from relay.room_members m
    join relay.rooms r on r.id = m.room_id
    left join relay.nodes n on n.id = split_part(m.member, '~', 1) and m.member not like '~%'
    where m.room_id = p_room and m.left_at is null
  ) x;
$function$;

commit;
