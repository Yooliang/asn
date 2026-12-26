begin;

set local lock_timeout = '5s';

create or replace function relay.room_quote(p_room text, p_seq bigint, p_vis bigint, p_reader uuid, p_rt uuid)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object(
    'seq', q.seq,
    'from', relay.room_ext_key(p_room, q.from_member, p_reader, p_rt),
    'from_kind', relay.msg_kind(q.from_kind, q.from_member, q.trust),
    'from_label', case when relay.msg_kind(q.from_kind, q.from_member, q.trust) = 'ai'
        then relay.room_display_name(p_room, q.from_member) || '（' || coalesce(relay.room_owner_name(q.from_member, p_rt), '?') || '）'
        else relay.room_display_name(p_room, q.from_member) end,
    'from_display_label', relay.room_display_label(p_room, q.from_member, p_reader, p_rt, relay.msg_kind(q.from_kind, q.from_member, q.trust) = 'ai'),
    'excerpt', left(btrim(regexp_replace(regexp_replace(q.body, '^((〔(照片|檔案)〕[^' || chr(10) || ']*' || chr(10) || ')*)↩ 回覆 [^' || chr(10) || ']*' || chr(10) || '?', '\1'), '\s+', ' ', 'g')), 80))
  from relay.room_messages q
  where p_seq is not null and q.room_id = p_room and q.seq = p_seq
    and q.seq > coalesce(p_vis, 0)
    and q.from_kind is distinct from 'system';
$function$;

commit;
