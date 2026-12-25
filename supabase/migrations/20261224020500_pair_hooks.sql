begin;

set local lock_timeout = '5s';

create or replace function public.asn_relay_sent_status(p_node text, p_ids uuid[])
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'delivered_at', m.delivered_at,
        'acked_at', m.acked_at,
        'replied_at', (
          select min(r.created_at)
          from relay.messages r
          where r.reply_to = m.id
        )
      )
    ),
    '[]'::jsonb
  ) || relay.pair_sent_status(p_node, p_ids)
  from relay.messages m
  where m.from_node = p_node
    and m.id = any(coalesce(p_ids, array[]::uuid[]))
    and not (relay.dm_rooms_on_node(p_node) and exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id));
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
  if not v_ok and a.message_id is null and a.room_id is not null and a.tenant_id is not distinct from v_t then
    v_ok := relay.pair_attach_ok(p_node, a.room_id);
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

create or replace function public.asn_relay_asn_presence_set(p_node text, p_window text, p_version text, p_status text, p_psm text, p_foreground boolean default null, p_kind text default null, p_update_state text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_window text := btrim(p_window);
  v_psm text := nullif(btrim(coalesce(p_psm, '')), '');
  v_payload jsonb;
  v_lock_timeout text;
begin
  if v_window is null or char_length(v_window) not between 1 and 40 or v_window ~ '[[:cntrl:]]' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_status = 'offline' then
    update relay.asn_presence set version = case when p_version ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,16})?$' then p_version else version end,
      fg_at = null,
      updated_at = least(updated_at, now() - relay.online_window() - interval '1 second')
     where node = p_node and window_name = v_window;
  else
    if p_status is null or p_status not in ('online', 'away', 'busy')
       or p_version is null or p_version !~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,16})?$'
       or (v_psm is not null and (char_length(v_psm) > 80 or v_psm ~ '[[:cntrl:]]')) then
      return jsonb_build_object('error', 'bad_request');
    end if;
    if not exists (select 1 from relay.asn_presence where node = p_node and window_name = v_window) then
      delete from relay.asn_presence where node = p_node and window_name in (
        select window_name from relay.asn_presence
         where node = p_node and updated_at <= now() - relay.online_window()
         order by updated_at asc
         limit greatest((select count(*)::int from relay.asn_presence where node = p_node) - 19, 0));
      if (select count(*) from relay.asn_presence where node = p_node) >= 20 then
        return jsonb_build_object('error', 'too_many');
      end if;
    end if;
    insert into relay.asn_presence (node, window_name, version, status, psm, updated_at, fg_at, kind, update_state)
      values (p_node, v_window, p_version, p_status, v_psm, now(), case when p_foreground is false then null else now() end,
              case when p_kind in ('cloud-agent-node', 'cloud-agent-python', 'muse', 'headless') then p_kind end,
              case when p_update_state in ('current', 'available', 'failed') then p_update_state end)
    on conflict (node, window_name) do update
      set version = excluded.version, status = excluded.status, psm = excluded.psm, updated_at = excluded.updated_at, fg_at = excluded.fg_at,
          kind = excluded.kind, update_state = excluded.update_state;
  end if;
  begin
    v_lock_timeout := current_setting('lock_timeout');
    perform set_config('lock_timeout', '1s', true);
    if p_status = 'offline' then
      v_payload := jsonb_build_object('window_name', v_window, 'status', 'offline');
    else
      v_payload := jsonb_build_object('window_name', v_window, 'version', p_version, 'status', p_status);
      if v_psm is not null then
        v_payload := v_payload || jsonb_build_object('psm', v_psm);
      end if;
      if p_foreground is not null then
        v_payload := v_payload || jsonb_build_object('foreground', p_foreground);
      end if;
    end if;
    insert into relay.reports as r (node, kind, payload, hash, size, updated_at, changed_at, written_at)
      values (p_node, 'presence', v_payload, encode(sha256(convert_to(v_payload::text, 'utf8')), 'hex'), octet_length(v_payload::text), now(), now(), now())
    on conflict (node, kind) do update
      set payload = excluded.payload, hash = excluded.hash, size = excluded.size,
          updated_at = excluded.updated_at, written_at = excluded.written_at,
          changed_at = case when r.hash = excluded.hash then r.changed_at else excluded.changed_at end;
    perform set_config('lock_timeout', v_lock_timeout, true);
  exception when others then
    raise warning 'presence 鏡寫失敗 node=% sqlstate=%', p_node, sqlstate;
  end;
  return jsonb_build_object('ok', true) || relay.dm_state(p_node);
end;
$function$;

commit;
