begin;

create or replace function public.asn_device_code_start(p_ip_hash text, p_device_hash text, p_user_hash text, p_interval integer default 5,
  p_kind text default null, p_label text default null, p_claim_vendor text default null, p_claim_account text default null,
  p_sign_pub text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_exp timestamptz;
  v_int integer := least(greatest(coalesce(p_interval, 5), 2), 30);
  v_label text := nullif(btrim(p_label), '');
  v_pub text := case when p_kind is null then p_sign_pub else null end;
begin
  if p_ip_hash is null or p_device_hash is null or p_user_hash is null
     or (p_kind is not null and p_kind <> 'cloud')
     or ((p_claim_vendor is null) <> (p_claim_account is null))
     or (p_claim_vendor is not null and (p_kind is distinct from 'cloud'
         or p_claim_vendor not in ('claude', 'codex', 'grok', 'muse') or char_length(p_claim_account) not between 3 and 120
         or p_claim_account <> lower(p_claim_account) or p_claim_account !~ '^[^[:space:][:cntrl:]@]+@[^[:space:][:cntrl:]@]+$'))
     or (v_pub is not null and v_pub !~ '^[A-Za-z0-9_-]{43}$')
     or (v_label is not null and (char_length(v_label) > 40 or v_label ~ '[[:cntrl:]]')) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  perform relay.asn_device_code_sweep();
  if (select count(*) from relay.device_codes where ip_hash = p_ip_hash and created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  begin
    insert into relay.device_codes (device_hash, user_hash, ip_hash, interval_s, client_kind, client_name, claim_vendor, claim_account, for_pub, expires_at)
      values (p_device_hash, p_user_hash, p_ip_hash, v_int, p_kind, v_label, p_claim_vendor, p_claim_account, v_pub,
        now() + case when p_kind = 'cloud' then interval '10 minutes' else interval '15 minutes' end)
      returning expires_at into v_exp;
  exception when unique_violation then
    return jsonb_build_object('error', 'collision');
  end;
  return jsonb_build_object('expires_at', v_exp, 'interval', v_int);
end;
$function$;
revoke all on function public.asn_device_code_start(text, text, text, integer, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_device_code_start(text, text, text, integer, text, text, text, text, text) to service_role;

commit;
