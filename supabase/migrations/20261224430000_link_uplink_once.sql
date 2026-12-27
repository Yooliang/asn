begin;

create table if not exists relay.link_uplink_used (
  jti text not null,
  keep_until timestamptz not null,
  constraint link_uplink_used_pkey primary key (jti)
);
create index if not exists link_uplink_used_keep_idx on relay.link_uplink_used (keep_until);
alter table relay.link_uplink_used enable row level security;
revoke all on relay.link_uplink_used from public, anon, authenticated;

create or replace function public.asn_relay_link_uplink_once(p_jti text, p_exp bigint)
 returns boolean
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_keep timestamptz := to_timestamp(p_exp) + interval '2 minutes';
begin
  if p_jti is null or v_keep is null or v_keep <= now() then
    return false;
  end if;
  delete from relay.link_uplink_used u
   where u.jti in (select o.jti from relay.link_uplink_used o where o.keep_until <= now() order by o.keep_until limit 100 for update skip locked);
  insert into relay.link_uplink_used (jti, keep_until) values (p_jti, v_keep) on conflict (jti) do nothing;
  return found;
end;
$function$;
revoke all on function public.asn_relay_link_uplink_once(text, bigint) from public, anon, authenticated;
grant execute on function public.asn_relay_link_uplink_once(text, bigint) to service_role;

commit;
