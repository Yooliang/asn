begin;

set local lock_timeout = '5s';

alter table relay.nodes add column if not exists revoked_key_hash text;
create index if not exists nodes_revoked_key_hash on relay.nodes (revoked_key_hash) where revoked_key_hash is not null;

create or replace function relay.keep_revoked_key() returns trigger
 language plpgsql security definer set search_path to ''
as $function$
begin
  if old.status = 'active' and new.status in ('left', 'revoked') and coalesce(old.kind, '') <> 'web' then
    new.revoked_key_hash := old.key_hash;
  end if;
  return new;
end;
$function$;
revoke all on function relay.keep_revoked_key() from public, anon, authenticated;

drop trigger if exists nodes_keep_revoked_key on relay.nodes;
create trigger nodes_keep_revoked_key before update of status on relay.nodes for each row execute function relay.keep_revoked_key();

create or replace function public.asn_relay_key_state(p_key_hash text) returns text
 language sql stable security definer set search_path to ''
as $function$
  select case when exists (select 1 from relay.nodes n where n.revoked_key_hash = p_key_hash) then 'revoked' else 'unknown' end
$function$;
revoke all on function public.asn_relay_key_state(text) from public, anon, authenticated;
grant execute on function public.asn_relay_key_state(text) to service_role;

commit;
