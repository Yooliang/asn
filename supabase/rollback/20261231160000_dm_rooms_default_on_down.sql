begin;

set local lock_timeout = '5s';

insert into relay.account_events (user_id, event, at, node, detail)
  select t.owner_user, 'dm_rooms_set', t.created_at, null, jsonb_build_object('value', true, 'by', 'default')
    from relay.tenants t
   where t.owner_user is not null and relay.dm_rooms_on(t.owner_user)
     and not exists (select 1 from relay.account_events e where e.user_id = t.owner_user and e.event = 'dm_rooms_set' and e.detail ->> 'value' = 'true');

create or replace function relay.dm_rooms_on(p_user uuid) returns boolean
 language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select case t.features -> 'dm_rooms' when 'true'::jsonb then true when 'false'::jsonb then false end
       from relay.tenants t where t.owner_user = p_user),
    false)
$function$;

create or replace function public.asn_relay_dm_rooms_set(p_user uuid, p_on boolean) returns jsonb
 language plpgsql security definer set search_path to ''
as $function$
begin
  update relay.tenants
     set features = case when p_on is null then coalesce(features, '{}'::jsonb) - 'dm_rooms'
                         else coalesce(features, '{}'::jsonb) || jsonb_build_object('dm_rooms', p_on) end
   where owner_user = p_user;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  insert into relay.account_events (user_id, event, node, detail)
    values (p_user, 'dm_rooms_set', null, jsonb_build_object('value', p_on));
  return jsonb_build_object('ok', true, 'on', relay.dm_rooms_on(p_user));
end;
$function$;

commit;
