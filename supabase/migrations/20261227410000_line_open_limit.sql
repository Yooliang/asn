begin;

create or replace function public.asn_relay_line_login_hit(p_ip_hash text, p_line_hash text, p_ip_max integer, p_line_max integer)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_last timestamptz;
  v_held boolean := false;
begin
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' or (p_line_hash is not null and p_line_hash !~ '^[0-9a-f]{64}$')
     or p_ip_max is null or p_ip_max < 1 or p_line_max is null or p_line_max < 1 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  delete from relay.line_login_hits where at < now() - interval '1 hour';
  if p_line_hash is not null then
    perform pg_advisory_xact_lock(hashtext('line_login:' || p_line_hash));
    select max(at) into v_last from relay.line_login_hits where line_hash = p_line_hash;
    v_held := coalesce(v_last > now() - interval '5 minutes', false)
      and (select count(*) from relay.line_login_hits where line_hash = p_line_hash and at > v_last - interval '5 minutes') > p_line_max;
  end if;
  insert into relay.line_login_hits (ip_hash, line_hash) values (p_ip_hash, case when v_held then null else p_line_hash end);
  if (select count(*) from relay.line_login_hits where ip_hash = p_ip_hash and at > now() - interval '1 hour') > p_ip_max then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  if v_held or (p_line_hash is not null
     and (select count(*) from relay.line_login_hits where line_hash = p_line_hash and at > now() - interval '5 minutes') > p_line_max) then
    return jsonb_build_object('error', 'line_too_often');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.asn_relay_line_login_hit(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.asn_relay_line_login_hit(text, text, integer, integer) to service_role;

commit;
