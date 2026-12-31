begin;
set local lock_timeout = '5s';

drop trigger if exists tenants_off_drop_ledger_keys on relay.tenants;
drop trigger if exists web_sessions_drop_ledger_key on relay.web_sessions;
drop function if exists relay.tenant_off_drop_ledger_keys();
drop function if exists relay.web_ledger_key_drop();
drop function if exists public.asn_relay_web_ledger_key(uuid, uuid, text);
drop table if exists relay.web_ledger_keys;

commit;
