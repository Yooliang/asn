begin;

set local lock_timeout = '5s';

alter table relay.account_switches add column if not exists client_id uuid;
create unique index if not exists account_switches_client_uidx on relay.account_switches (tenant_id, client_id) where client_id is not null;

drop function if exists public.asn_relay_acct_switch(text, text, text, text, uuid);
CREATE OR REPLACE FUNCTION public.asn_relay_acct_switch(p_actor text, p_node text, p_vendor text, p_email text, p_signed_user uuid DEFAULT NULL::uuid, p_client_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_t uuid;
  v_topic text;
  v_id uuid;
  v_signed boolean := public.asn_user_owns_node(p_signed_user, p_actor);
  v_old relay.account_switches%rowtype;
begin
  select tenant_id into v_t from relay.nodes
    where id = p_actor and status = 'active'
      and (role = 'owner' or v_signed);
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  perform public.asn_relay_acct_expire();
  if p_client_id is not null then
    update relay.account_switches set client_id = null
      where tenant_id = v_t and client_id = p_client_id and status = 'failed' and taken_at is null;
    select * into v_old from relay.account_switches where tenant_id = v_t and client_id = p_client_id;
    if found then
      if (v_old.requested_by, v_old.node, v_old.vendor, v_old.email) is distinct from (p_actor, p_node, p_vendor, p_email) then
        return jsonb_build_object('error', 'bad_request');
      end if;
      return jsonb_build_object('id', v_old.id, 'bell_topic', (select bell_topic from relay.nodes where id = v_old.node));
    end if;
  end if;
  select bell_topic into v_topic from relay.nodes where id = p_node and status = 'active' and tenant_id is not distinct from v_t;
  if v_topic is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_vendor is null or p_vendor not in ('claude', 'grok') then
    return jsonb_build_object('error', 'bad_vendor');
  end if;
  if not public.asn_relay_acct_email_ok(p_email) then
    return jsonb_build_object('error', 'bad_email');
  end if;
  if not exists (select 1 from relay.asn_presence where node = p_node and updated_at > now() - relay.online_window()) then
    return jsonb_build_object('error', 'asn_offline');
  end if;
  if not exists (select 1 from relay.asn_accounts a, jsonb_array_elements(a.accounts) e where a.node = p_node and e->>'vendor' = p_vendor and e->>'email' = p_email) then
    return jsonb_build_object('error', 'unknown_account');
  end if;
  select id into v_id from relay.account_switches
    where node = p_node and requested_by = p_actor and vendor = p_vendor and email = p_email and status in ('pending', 'taken')
    order by created_at desc limit 1;
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'bell_topic', v_topic);
  end if;
  if exists (select 1 from relay.account_switches where node = p_node and status in ('pending', 'taken')) then
    return jsonb_build_object('error', 'busy');
  end if;
  if (select count(*) from relay.account_switches where node = p_node and created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  insert into relay.account_switches (tenant_id, requested_by, node, vendor, email, signed, client_id)
    values (v_t, p_actor, p_node, p_vendor, p_email, v_signed, p_client_id)
    on conflict (tenant_id, client_id) where client_id is not null do nothing
    returning id into v_id;
  if v_id is null then
    select id into v_id from relay.account_switches
      where tenant_id = v_t and client_id = p_client_id and requested_by = p_actor and node = p_node and vendor = p_vendor and email = p_email;
    if not found then
      return jsonb_build_object('error', 'bad_request');
    end if;
  end if;
  return jsonb_build_object('id', v_id, 'bell_topic', v_topic);
end;
$function$;
revoke all on function public.asn_relay_acct_switch(text, text, text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_acct_switch(text, text, text, text, uuid, uuid) to service_role;

commit;
