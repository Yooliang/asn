begin;

set local lock_timeout = '5s';

do $patch$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_group_list(text, boolean, uuid)'::regprocedure), E'\r', '');
  v_before constant text := E'\'partner_id\', coalesce(rm.partner_id, relay.room_member_partner(rm.member))))';
  v_after constant text := ' order by rm.member)';
  v_add constant text := E' || case when (select relay.dm_rooms_on_node(p_node)) then jsonb_build_object(\'visible_from_seq\', rm.visible_from_seq) else \'{}\'::jsonb end';
begin
  if position(v_add in v_def) > 0 then
    return;
  end if;
  if (char_length(v_def) - char_length(replace(v_def, v_before || v_after, ''))) <> char_length(v_before || v_after) then
    raise exception '群組列表的內容和預期不同，「從哪一號開始看得到」那一欄接不上去';
  end if;
  execute replace(v_def, v_before || v_after, v_before || v_add || v_after);
end
$patch$;

commit;
