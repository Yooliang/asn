begin;

set local lock_timeout = '5s';

create or replace function relay.dm_identity_ok(p_identity text) returns boolean
 language sql immutable set search_path to ''
as $function$
  select p_identity ~ '^(u:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|p:p_[0-9a-f]{20}|n:[A-Za-z0-9_-]{1,32}(/.{1,120})?)$'
$function$;
revoke all on function relay.dm_identity_ok(text) from public, anon, authenticated;
grant execute on function relay.dm_identity_ok(text) to service_role;

alter table relay.rooms
  add column kind text not null default 'group',
  add column pair_a text collate "C",
  add column pair_b text collate "C",
  add constraint rooms_kind_check check (kind in ('group', 'pair')),
  add constraint rooms_pair_check check (
    case when kind = 'pair'
      then pair_a is not null and pair_b is not null and pair_a < pair_b
           and relay.dm_identity_ok(pair_a) and relay.dm_identity_ok(pair_b)
      else pair_a is null and pair_b is null end);
create unique index rooms_pair_key on relay.rooms (pair_a, pair_b) where kind = 'pair';

alter table relay.room_members
  add column identity text collate "C",
  add column read_at timestamptz,
  add constraint room_members_identity_check check (identity is null or relay.dm_identity_ok(identity));
create unique index room_members_identity_key on relay.room_members (room_id, identity) where identity is not null;

alter table relay.room_messages
  add column from_identity text collate "C",
  add column from_node text,
  add column owner_signed boolean not null default false,
  add column expects_reply boolean,
  add column if not exists client_id uuid,
  add column voice boolean not null default false,
  add column forwarded_from text,
  add column about_partner_id text,
  add column push_due timestamptz,
  add column legacy_id uuid,
  drop constraint room_messages_sys_topic_check,
  add constraint room_messages_sys_topic_check check (sys_topic is null or (sys_topic ~ '^(alert|sys):[a-z_]{1,30}$' and from_kind = 'system')) not valid;

create table relay.room_cursors (
  room_id text not null references relay.rooms(id) on delete cascade,
  identity text collate "C" not null,
  node text not null references relay.nodes(id) on delete cascade,
  delivered_seq bigint not null default 0,
  acked_seq bigint not null default 0,
  acked_ahead int8multirange not null default '{}',
  delivered_at timestamptz,
  acked_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (room_id, identity, node),
  constraint room_cursors_identity_check check (relay.dm_identity_ok(identity)),
  constraint room_cursors_seq_check check (acked_seq >= 0 and delivered_seq >= acked_seq),
  constraint room_cursors_ahead_check check (
    isempty(acked_ahead)
    or (not lower_inf(acked_ahead) and not upper_inf(acked_ahead)
        and lower(acked_ahead) > acked_seq + 1 and upper(acked_ahead) <= delivered_seq + 1))
);
create index room_cursors_node_idx on relay.room_cursors (node);
alter table relay.room_cursors enable row level security;
revoke all on relay.room_cursors from public, anon, authenticated;

create table relay.dm_legacy_ids (
  legacy_id uuid primary key,
  room_id text not null,
  seq bigint not null,
  constraint dm_legacy_ids_message_fkey foreign key (room_id, seq)
    references relay.room_messages(room_id, seq) on update cascade on delete cascade
);
create index dm_legacy_ids_message_idx on relay.dm_legacy_ids (room_id, seq);
alter table relay.dm_legacy_ids enable row level security;
revoke all on relay.dm_legacy_ids from public, anon, authenticated;

create or replace function relay.room_members_pair_guard() returns trigger
 language plpgsql security definer set search_path to ''
as $function$
begin
  if exists (select 1 from relay.rooms r where r.id = new.room_id and r.kind = 'pair'
               and (new.identity is null or new.identity not in (r.pair_a, r.pair_b))) then
    raise exception 'pair_members_only' using errcode = 'check_violation';
  end if;
  return new;
end;
$function$;
revoke all on function relay.room_members_pair_guard() from public, anon, authenticated;
create trigger room_members_pair_guard before insert or update of room_id, identity on relay.room_members
  for each row execute function relay.room_members_pair_guard();

create or replace function relay.dm_rooms_on(p_user uuid) returns boolean
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select case t.features -> 'dm_rooms' when 'true'::jsonb then true when 'false'::jsonb then false end
       from relay.tenants t where t.owner_user = p_user),
    false)
$function$;
revoke all on function relay.dm_rooms_on(uuid) from public, anon, authenticated;
grant execute on function relay.dm_rooms_on(uuid) to service_role;

create or replace function public.asn_relay_dm_rooms_set(p_user uuid, p_on boolean) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
begin
  update relay.tenants
     set features = case when p_on is null then coalesce(features, '{}'::jsonb) - 'dm_rooms'
                         else coalesce(features, '{}'::jsonb) || jsonb_build_object('dm_rooms', p_on) end
   where owner_user = p_user;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  insert into relay.account_events (user_id, event, node, detail)
    values (p_user, 'dm_rooms_set', null, jsonb_build_object('value', p_on));
  return jsonb_build_object('ok', true, 'on', relay.dm_rooms_on(p_user));
end;
$function$;
revoke all on function public.asn_relay_dm_rooms_set(uuid, boolean) from public, anon, authenticated;
grant execute on function public.asn_relay_dm_rooms_set(uuid, boolean) to service_role;

CREATE OR REPLACE FUNCTION relay.room_is_member(p_room text, p_key text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from relay.room_members m join relay.rooms r on r.id = m.room_id
    where m.room_id = p_room and m.member = p_key and m.left_at is null and r.archived_at is null and r.kind = 'group'
  );
$function$;

create or replace function relay.room_human_member(p_room text, p_user uuid)
 returns text language sql stable security definer set search_path to ''
as $function$
  select m.member from relay.room_members m join relay.rooms r on r.id = m.room_id
  where m.room_id = p_room and m.left_at is null and r.archived_at is null and r.kind = 'group'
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
  select exists (select 1 from relay.rooms r where r.id = p_room and r.kind = 'group' and r.tenant_id is not distinct from relay.node_tenant(p_node));
$function$;

create or replace function relay.room_host(p_room text)
 returns uuid language sql stable security definer set search_path to ''
as $function$
  select coalesce(r.created_by_user, (select t.owner_user from relay.tenants t where t.id = r.tenant_id))
  from relay.rooms r where r.id = p_room and r.kind = 'group';
$function$;

create or replace function relay.group_limit_hit(p_user uuid, p_creating boolean)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select (p_creating and (select count(*) from relay.rooms r where r.created_by_user = p_user and r.archived_at is null and r.kind = 'group') >= 20)
      or (select count(*) from relay.room_members m join relay.rooms r on r.id = m.room_id
          where m.member = '~u:' || p_user::text and m.left_at is null and r.archived_at is null and r.kind = 'group') >= 50;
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
        join relay.rooms r on r.tenant_id = c.tenant_id and r.archived_at is null and r.kind = 'group'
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
  if not v_ok and a.message_id is null and a.room_id is not null and v_t is not null
     and exists (select 1 from relay.rooms g where g.id = a.room_id and g.kind = 'group') then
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
  where r.archived_at is null and r.kind = 'group'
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
        where rm.member = '~u:' || v_u::text and rm.left_at is not null and r.kind = 'group'
        order by rm.left_at desc
        limit 20
      ) x)) end;
end;
$function$;

commit;

alter table relay.room_messages validate constraint room_messages_sys_topic_check;
