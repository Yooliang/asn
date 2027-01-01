begin;

set local lock_timeout = '5s';

do $patch$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_partner_succeed(uuid, text, text, text, text)'::regprocedure), E'\r', '');
  v_after constant text := E'\n  update relay.partner_handovers set partner_id = v_p.partner_id where partner_id = v_n.partner_id and replaced_id is not null;\n';
  v_add constant text := E'  perform relay.pair_reident(\'p:\' || v_n.partner_id, \'p:\' || v_p.partner_id);\n';
begin
  if position('relay.pair_reident(' in v_def) > 0 then
    return;
  end if;
  if (char_length(v_def) - char_length(replace(v_def, v_after, ''))) <> char_length(v_after) then
    raise exception '接班函式的內容和預期不同，兩人對話換身分那一步接不上去';
  end if;
  execute replace(v_def, v_after, v_after || v_add);
end
$patch$;

commit;
