begin;

delete from relay.setup_requests where kind in ('grok', 'minimax');
update relay.nodes set caps = caps - 'login_grok' - 'login_minimax' where caps ?| array['login_grok', 'login_minimax'];

alter table relay.setup_requests drop constraint if exists setup_requests_kind_check;
alter table relay.setup_requests add constraint setup_requests_kind_check check (kind in ('claude', 'codex', 'agy', 'grok'));

alter table relay.setup_requests drop constraint if exists setup_requests_device_ck;
alter table relay.setup_requests add constraint setup_requests_device_ck check (
  (rid is null or rid ~ '^[A-Za-z0-9_-]{22}$')
  and (req_payload is null or char_length(req_payload) <= 1024)
  and (req_sig is null or req_sig ~ '^[A-Za-z0-9_-]{86}$')
  and (req_p_node is null or req_p_node ~ '^[A-Za-z0-9_-]{1,32}$')
  and (t_eph_pub is null or t_eph_pub ~ '^[A-Za-z0-9_-]{43}$')
  and (cipher is null or (char_length(cipher) between 16 and 4096 and cipher ~ '^[A-Za-z0-9_-]+$'))
  and (t_sig is null or t_sig ~ '^[A-Za-z0-9_-]{86}$')
  and (case when kind in ('codex', 'grok') or (kind = 'claude' and mode = 'relogin_phone')
            then rid is not null and req_payload is not null and req_sig is not null and req_p_node is not null and expires_at is not null
            else rid is null and req_payload is null and req_sig is null and req_p_node is null and cipher is null and t_sig is null end)
);

create or replace function relay.setup_kind_version_ok(p_version text, p_kind text)
  returns boolean language sql immutable set search_path to ''
as $function$
  select relay.setup_version_ok(p_version)
     and coalesce(
       string_to_array(substring(p_version from '^([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6})(?![0-9])'), '.')::int[]
         >= case p_kind when 'claude' then array[0, 2, 2] when 'codex' then array[0, 2, 17] else array[9999, 0, 0] end,
       false);
$function$;
revoke all on function relay.setup_kind_version_ok(text, text) from public, anon, authenticated;

do $$
declare
  v_row record;
  v_fn oid;
  v_def text;
begin
  for v_row in select * from (values
    ('asn_setup_request', '(''claude'', ''codex'', ''agy'', ''grok'', ''minimax'')', '(''claude'', ''codex'', ''agy'', ''grok'')'),
    ('asn_setup_request', '(''codex'', ''grok'', ''minimax'')', '(''codex'', ''grok'')'),
    ('asn_relay_setup_poll', '(''codex'', ''grok'', ''minimax'')', '(''codex'', ''grok'')'),
    ('asn_relay_setup_code_put', '(''codex'', ''grok'', ''minimax'')', '(''codex'', ''grok'')'),
    ('asn_setup_request', 'if (p_mode = ''relogin_phone'' and not relay.node_cap_fresh(p_node, ''login_phone'')) or (p_kind in (''grok'', ''minimax'') and not relay.node_cap_fresh(p_node, ''login_'' || p_kind)) then', 'if p_mode = ''relogin_phone'' and not relay.node_cap_fresh(p_node, ''login_phone'') then'),
    ('asn_relay_set_node_caps', '(''login_phone'', ''login_grok'', ''login_minimax'', ''partner_ops''', '(''login_phone'', ''partner_ops''')
  ) t(fn, was, now) loop
    select p.oid into strict v_fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_row.fn;
    v_def := pg_get_functiondef(v_fn);
    continue when position(v_row.now in v_def) > 0;
    if array_length(string_to_array(v_def, v_row.was), 1) is distinct from 2 then
      raise exception '%：找不到唯一一處「%」，沒有改', v_row.fn, v_row.was;
    end if;
    execute replace(v_def, v_row.was, v_row.now);
  end loop;
end
$$;

commit;
