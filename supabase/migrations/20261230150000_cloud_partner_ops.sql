begin;

do $$
declare
  v_fn constant regprocedure := 'public.asn_relay_set_node_caps(text, jsonb)'::regprocedure;
  v_was constant text := 'v_k not in (''login_phone'',';
  v_now constant text := 'v_k not in (''login_phone'', ''partner_ops'',';
  v_def text := pg_get_functiondef(v_fn);
begin
  if position('''partner_ops''' in v_def) > 0 then
    return;
  end if;
  if array_length(string_to_array(v_def, v_was), 1) is distinct from 2 then
    raise exception 'asn_relay_set_node_caps：找不到唯一一處節點能力名單，沒有改';
  end if;
  execute replace(v_def, v_was, v_now);
end
$$;

create or replace function relay.cloud_takes_ops(p_node text)
 returns boolean language sql stable set search_path to ''
as $function$
  select relay.node_cap_fresh(p_node, 'partner_ops')
     and exists (select 1 from relay.nodes n where n.id = p_node and n.kind = 'cloud');
$function$;
revoke all on function relay.cloud_takes_ops(text) from public, anon, authenticated;

do $$
declare
  v_fn oid;
  v_was text := 'if p_op <> ''info'' and v_l is null then';
  v_now text := 'if p_op <> ''info'' and v_l is null and not (p_op = ''rename'' and relay.cloud_takes_ops(p_node)) then';
  v_def text;
begin
  select p.oid into strict v_fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'asn_relay_partner_op';
  v_def := pg_get_functiondef(v_fn);
  if position(v_now in v_def) > 0 then
    return;
  end if;
  if array_length(string_to_array(v_def, v_was), 1) is distinct from 2 then
    raise exception 'asn_relay_partner_op：找不到唯一一處「沒有開放遠端管理」的判斷，沒有改';
  end if;
  execute replace(v_def, v_was, v_now);
end
$$;

commit;
