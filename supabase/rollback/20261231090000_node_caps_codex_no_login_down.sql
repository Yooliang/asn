begin;

update relay.nodes set caps = caps - 'codex_no_login' where caps ? 'codex_no_login';

do $$
declare
  v_fn oid := 'public.asn_relay_set_node_caps(text, jsonb)'::regprocedure;
  v_was text := '''codex_no_login'', ';
  v_now text := '';
  v_def text := pg_get_functiondef(v_fn);
begin
  if position('codex_no_login' in v_def) > 0 then
    if array_length(string_to_array(v_def, v_was), 1) is distinct from 2 then
      raise exception '節點能力的內容和預期不同，codex_no_login 沒有改';
    end if;
    execute replace(v_def, v_was, v_now);
  end if;
end
$$;

commit;
