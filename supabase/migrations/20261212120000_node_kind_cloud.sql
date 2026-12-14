begin;

update relay.nodes set kind = 'cloud'
 where created_via = 'cloud-invite' and (kind is null or kind = 'other');

create or replace function public.asn_cloud_node_create(p_user uuid, p_name text, p_key_hash text, p_bell_topic text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_t relay.tenants%rowtype;
  v_name text := btrim(p_name);
  v_id text;
  v_tries int := 0;
begin
  if p_user is null or v_name is null or char_length(v_name) not between 1 and 40 or v_name ~ '[[:cntrl:]]'
     or p_key_hash is null or p_bell_topic is null then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_t := relay.asn_ensure_tenant(p_user, null);
  if v_t.status <> 'active' then
    return jsonb_build_object('error', 'tenant_inactive');
  end if;
  if (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and coalesce(kind, '') <> 'web') >= 20
     or (select count(*) from relay.nodes where owner_user = p_user and status = 'active' and created_via = 'cloud-invite') >= 10 then
    return jsonb_build_object('error', 'too_many');
  end if;
  loop
    v_id := coalesce(v_t.id_prefix, 'n') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
    begin
      insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, can_invite, machine, status, last_seen_at, tenant_id, owner_user, created_via)
        values (v_id, v_name, p_key_hash, p_bell_topic, 'cloud', 'member', false, '雲端代理', 'active', null, v_t.id, p_user, 'cloud-invite');
      exit;
    exception when unique_violation then
      v_tries := v_tries + 1;
      if v_tries >= 5 then
        return jsonb_build_object('error', 'internal');
      end if;
    end;
  end loop;
  insert into relay.account_events (user_id, event, node) values (p_user, 'cloud_node_created', v_id);
  return jsonb_build_object('id', v_id, 'name', v_name);
end;
$function$;
revoke all on function public.asn_cloud_node_create(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_cloud_node_create(uuid, text, text, text) to service_role;

commit;
