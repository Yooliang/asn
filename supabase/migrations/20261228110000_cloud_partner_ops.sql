begin;

create or replace function public.asn_relay_set_node_caps(p_node text, p_caps jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_k text;
  v_n int;
begin
  if p_caps is null or jsonb_typeof(p_caps) <> 'object' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  for v_k in select jsonb_object_keys(p_caps) loop
    if v_k not in ('login_phone', 'ask_serve', 'ask_show', 'cloud_presence', 'room_perm', 'partner_ops', 'login_window')
       or jsonb_typeof(p_caps -> v_k) <> 'number'
       or (p_caps ->> v_k) !~ '^([1-9]|[1-9][0-9])$' then
      return jsonb_build_object('error', 'bad_request');
    end if;
  end loop;
  update relay.nodes set caps = p_caps, caps_at = now()
    where id = p_node and status = 'active'
      and (caps is distinct from p_caps or caps_at is null or caps_at <= now() - relay.online_window() * 3);
  get diagnostics v_n = row_count;
  if v_n = 0 and not exists (select 1 from relay.nodes where id = p_node and status = 'active') then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_set_node_caps(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_set_node_caps(text, jsonb) to service_role;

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
