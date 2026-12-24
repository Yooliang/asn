begin;

set local lock_timeout = '5s';

do $guard$
begin
  if exists (select 1 from relay.rooms where kind = 'pair') then
    raise exception '已經有兩人對話，不能直接回復，要先照設計文件 2.5 節第 5 點反向複製回舊表';
  end if;
end
$guard$;

CREATE OR REPLACE FUNCTION relay.room_is_member(p_room text, p_key text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from relay.room_members m join relay.rooms r on r.id = m.room_id
    where m.room_id = p_room and m.member = p_key and m.left_at is null and r.archived_at is null
  );
$function$;

create or replace function relay.room_human_member(p_room text, p_user uuid)
 returns text language sql stable security definer set search_path to ''
as $function$
  select m.member from relay.room_members m join relay.rooms r on r.id = m.room_id
  where m.room_id = p_room and m.left_at is null and r.archived_at is null
    and (m.member = '~u:' || p_user::text
         or (m.member = '~owner' and exists (select 1 from relay.tenants t where t.id = r.tenant_id and t.owner_user = p_user)))
  order by (m.member like '~u:%') desc limit 1;
$function$;

CREATE OR REPLACE FUNCTION relay.room_in_tenant(p_room text, p_node text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (select 1 from relay.rooms r where r.id = p_room and r.tenant_id is not distinct from relay.node_tenant(p_node));
$function$;

create or replace function relay.room_host(p_room text)
 returns uuid language sql stable security definer set search_path to ''
as $function$
  select coalesce(r.created_by_user, (select t.owner_user from relay.tenants t where t.id = r.tenant_id))
  from relay.rooms r where r.id = p_room;
$function$;

create or replace function relay.group_limit_hit(p_user uuid, p_creating boolean)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select (p_creating and (select count(*) from relay.rooms r where r.created_by_user = p_user and r.archived_at is null) >= 20)
      or (select count(*) from relay.room_members m join relay.rooms r on r.id = m.room_id
          where m.member = '~u:' || p_user::text and m.left_at is null and r.archived_at is null) >= 50;
$function$;

create or replace function relay.report_can_read(p_caller text, p_target text, p_scope text)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select p_caller is not null and p_target is not null
    and exists (select 1 from relay.nodes where id = p_caller and status = 'active')
    and exists (select 1 from relay.nodes where id = p_target and status = 'active')
    and (
      p_caller = p_target
      or (p_scope = 'owner' and exists (
        select 1 from relay.nodes c
        where c.id = p_caller and public.asn_user_owns_node(c.owner_user, p_caller) and public.asn_user_owns_node(c.owner_user, p_target)))
      or (p_scope = 'room' and exists (
        select 1
        from relay.nodes c
        join relay.nodes t on t.id = p_target and t.tenant_id = c.tenant_id
        join relay.rooms r on r.tenant_id = c.tenant_id and r.archived_at is null
        where c.id = p_caller
          and exists (select 1 from relay.room_members m where m.room_id = r.id and m.left_at is null
                        and (m.member = c.id or left(m.member, char_length(c.id) + 1) = c.id || '~'))
          and exists (select 1 from relay.room_members m where m.room_id = r.id and m.left_at is null
                        and (m.member = t.id or left(m.member, char_length(t.id) + 1) = t.id || '~'))))
    );
$function$;

create or replace function public.asn_relay_attach_access(p_node text, p_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  a relay.attachments%rowtype;
  v_t uuid := relay.node_tenant(p_node);
  v_ok boolean := false;
begin
  select * into a from relay.attachments where id = p_id and status <> 'pending';
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if a.tenant_id is not distinct from v_t then
    if a.owner_node = p_node then
      v_ok := true;
    elsif a.message_id is not null then
      v_ok := exists (
        select 1 from relay.messages m
        where m.id = a.message_id
          and (m.to_node = p_node
            or (m.fanout_id is not null and exists (select 1 from relay.messages c where c.fanout_id = m.fanout_id and c.to_node = p_node))
            or (m.person_user is not null and exists (select 1 from relay.nodes pn where pn.id = p_node and pn.owner_user = m.person_user))));
    end if;
  end if;
  if not v_ok and a.message_id is null and a.room_id is not null and v_t is not null then
    v_ok := exists (select 1 from relay.room_members rm
      where rm.room_id = a.room_id and rm.left_at is null and split_part(rm.member, '~', 1) = p_node)
      or exists (select 1 from relay.room_members rm join relay.rooms r on r.id = rm.room_id
        where rm.room_id = a.room_id and rm.left_at is null and (rm.member = '~owner' or rm.member like '~u:%')
          and relay.member_tenant(rm.member, r.tenant_id) is not distinct from v_t);
  end if;
  if not v_ok then
    return jsonb_build_object('error', 'not_found');
  end if;
  if a.status = 'expired' or a.expires_at <= now() or a.removed_at is not null then
    return jsonb_build_object('error', 'expired');
  end if;
  return jsonb_build_object('path', a.storage_path, 'name', a.name, 'mime', a.mime, 'bytes', a.bytes);
end;
$function$;

create or replace function public.asn_relay_group_list(p_node text, p_owner boolean, p_signed_user uuid)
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

drop function if exists public.asn_relay_dm_rooms_set(uuid, boolean);
drop function if exists relay.dm_rooms_on(uuid);
drop trigger if exists room_members_pair_guard on relay.room_members;
drop function if exists relay.room_members_pair_guard();
drop table if exists relay.dm_legacy_ids;
drop table if exists relay.room_cursors;

alter table relay.room_messages
  drop constraint room_messages_sys_topic_check,
  add constraint room_messages_sys_topic_check check (sys_topic is null or (sys_topic ~ '^alert:[a-z_]{1,30}$' and from_kind = 'system')) not valid,
  drop column from_identity,
  drop column from_node,
  drop column owner_signed,
  drop column expects_reply,
  drop column voice,
  drop column forwarded_from,
  drop column about_partner_id,
  drop column push_due,
  drop column legacy_id;
do $client$
begin
  if not exists (select 1 from pg_catalog.pg_attribute
                  where attrelid = 'relay.room_messages'::regclass and attname = 'client_node' and not attisdropped) then
    alter table relay.room_messages drop column client_id;
  end if;
end
$client$;
alter table relay.room_members drop column identity, drop column read_at;
alter table relay.rooms drop column kind, drop column pair_a, drop column pair_b;
drop function if exists relay.dm_identity_ok(text);
update relay.tenants set features = features - 'dm_rooms' where features ? 'dm_rooms';

commit;

alter table relay.room_messages validate constraint room_messages_sys_topic_check;
