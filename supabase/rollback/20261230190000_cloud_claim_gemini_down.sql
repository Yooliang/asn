begin;

update relay.device_codes set bind_vendor = null, bind_account = null where bind_vendor = 'gemini';
update relay.device_codes set claim_vendor = null, claim_account = null where claim_vendor = 'gemini';
alter table relay.device_codes drop constraint if exists device_codes_bind_check;
alter table relay.device_codes add constraint device_codes_bind_check
  check ((bind_vendor is null and bind_account is null)
      or (bind_vendor is not null and bind_account is not null and bind_vendor in ('claude', 'codex', 'grok', 'muse') and char_length(bind_account) between 3 and 120
          and bind_account = lower(bind_account) and bind_account ~ '^[^[:space:][:cntrl:]@]+@[^[:space:][:cntrl:]@]+$'));

alter table relay.device_codes drop constraint if exists device_codes_claim_check;
alter table relay.device_codes add constraint device_codes_claim_check
  check ((claim_vendor is null and claim_account is null)
      or (claim_vendor is not null and claim_account is not null and claim_vendor in ('claude', 'codex', 'grok', 'muse') and char_length(claim_account) between 3 and 120
          and claim_account = lower(claim_account) and claim_account ~ '^[^[:space:][:cntrl:]@]+@[^[:space:][:cntrl:]@]+$'));

do $$
declare
  v_name text;
  v_fn oid;
  v_was text := '(''claude'', ''codex'', ''gemini'', ''grok'', ''muse'')';
  v_now text := '(''claude'', ''codex'', ''grok'', ''muse'')';
  v_def text;
begin
  foreach v_name in array array['asn_device_code_start', 'asn_device_code_approve'] loop
    select p.oid into strict v_fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_name;
    v_def := pg_get_functiondef(v_fn);
    continue when position(v_now in v_def) > 0;
    if array_length(string_to_array(v_def, v_was), 1) is distinct from 2 then
      raise exception '%：找不到唯一一處「%」，沒有改', v_name, v_was;
    end if;
    execute replace(v_def, v_was, v_now);
  end loop;
end
$$;

commit;
