begin;

set local lock_timeout = '5s';

create or replace function relay.group_build_upgrade(p_user uuid, p_src_node text, p_src_agent text, p_seed integer, p_name text, p_extra text[])
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_pid text := relay.partner_resolve(p_src_node, nullif(p_src_agent, ''), true);
  v_t uuid := relay.user_tenant(p_user);
  v_alias text := public.asn_person_alias(p_user);
  v_src text := case when coalesce(p_src_agent, '') = '' then p_src_node else p_src_node || '~' || p_src_agent end;
  v_id text := relay.group_new_id();
  v_oname text := (select t.owner_name from relay.tenants t where t.id = relay.user_tenant(p_user));
  v_name text;
  v_n integer := least(greatest(coalesce(p_seed, 40), 0), 50);
  v_copied integer := 0;
  v_last bigint;
  k text;
  r record;
begin
  v_name := left(coalesce(nullif(btrim(p_name), ''),
    v_oname || ' 與 ' || case when coalesce(p_src_agent, '') = '' then p_src_node else p_src_agent end || ' 的群組'), 60);
  insert into relay.rooms (id, name, created_by, tenant_id, created_by_user, origin)
    values (v_id, v_name, '~u:' || p_user::text, v_t, p_user,
            jsonb_build_object('node', p_src_node, 'agent', nullif(p_src_agent, '')));
  insert into relay.room_pins (room_id) values (v_id);
  perform relay.group_add_human(v_id, p_user, 'owner', 'upgrade', 0);
  perform relay.group_add_ai(v_id, v_src, p_user, 'upgrade', 0);
  foreach k in array coalesce(p_extra, array[]::text[]) loop
    if k <> v_src then perform relay.group_add_ai(v_id, k, p_user, 'upgrade', 0); end if;
  end loop;
  if v_n > 0 then
    for r in
      select * from (
        select (array_agg(m.body order by m.created_at, m.id))[1] as body,
               case when bool_or(m.from_agent = v_alias) then 'me' else 'them' end as dir,
               min(m.created_at) as at
        from relay.messages m
        where m.tenant_id = v_t and m.person_user = p_user
          and ((m.from_agent = v_alias and case when v_pid is not null and m.to_partner_id is not null then m.to_partner_id = v_pid
                                                else m.to_node = p_src_node and coalesce(m.to_agent, '') = coalesce(p_src_agent, '') end)
            or (m.from_agent is distinct from v_alias and case when v_pid is not null and m.from_partner_id is not null then m.from_partner_id = v_pid
                                                               else m.from_node = p_src_node and coalesce(m.from_agent, '') = coalesce(p_src_agent, '') end))
        group by coalesce(m.fanout_id, m.id)
        order by min(m.created_at) desc limit v_n
      ) g order by g.at
    loop
      perform relay.room_append(v_id, case when r.dir = 'me' then '~u:' || p_user::text else v_src end,
                                case when r.dir = 'me' then 'owner' else 'member' end, left(r.body, 20000), '{}'::text[],
                                case when r.dir = 'me' then 'human' else 'ai' end, true,
                                case when r.dir = 'me' then p_user end, r.at);
      v_copied := v_copied + 1;
    end loop;
  end if;
  select last_seq into v_last from relay.rooms where id = v_id;
  update relay.room_members set read_seq = v_last where room_id = v_id;
  if v_copied > 0 then
    perform relay.group_system_msg(v_id, '~u:' || p_user::text, '這個群組由一對一對話升級而來，前面 ' || v_copied || ' 則是複製的開頭紀錄。');
  end if;
  return jsonb_build_object('id', v_id, 'name', v_name, 'copied', v_copied);
end;
$function$;

commit;
