begin;

create or replace function public.asn_relay_set_launcher(p_node text, p_launcher jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_pi jsonb; v_models jsonb; v_lm jsonb; v_lv jsonb;
begin
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active' and (can_invite or can_roster)) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if p_launcher is not null and (
       jsonb_typeof(p_launcher) <> 'object'
    or jsonb_typeof(p_launcher->'profiles') is distinct from 'array'
    or jsonb_typeof(p_launcher->'cwd_allow') is distinct from 'array'
    or jsonb_array_length(p_launcher->'profiles') > 20
    or jsonb_array_length(p_launcher->'cwd_allow') > 50
    or octet_length((p_launcher - 'pi_models' - 'models')::text) > 16000
    or exists (select 1 from jsonb_array_elements(p_launcher->'profiles') p
               where jsonb_typeof(p->'id') is distinct from 'string' or char_length(p->>'id') not between 1 and 40
                  or char_length(coalesce(p->>'label', '')) > 60)
    or exists (select 1 from jsonb_array_elements(p_launcher->'cwd_allow') c
               where jsonb_typeof(c) <> 'string' or char_length(c #>> '{}') not between 1 and 260)
  ) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_launcher is not null and jsonb_typeof(p_launcher->'pi_models') = 'array' then
    select jsonb_agg(jsonb_build_object('provider', e->>'provider', 'model', e->>'model')
        || case when jsonb_typeof(e->'thinking') = 'boolean' then jsonb_build_object('thinking', e->'thinking') else '{}'::jsonb end order by o) into v_pi
      from (
        select e, o from jsonb_array_elements(p_launcher->'pi_models') with ordinality as t(e, o)
        where jsonb_typeof(e) = 'object'
          and jsonb_typeof(e->'provider') = 'string' and jsonb_typeof(e->'model') = 'string'
          and relay.valid_model_id(e->>'provider')
          and relay.valid_model_id(e->>'model')
        order by o limit 200
      ) s;
    if v_pi is not null and octet_length(v_pi::text) > 28000 then
      v_pi := null;
    end if;
  end if;
  if p_launcher is not null and jsonb_typeof(p_launcher->'models') = 'array'
     and octet_length((p_launcher->'models')::text) <= 32000 then
    v_models := relay.sanitize_launcher_models(p_launcher->'models');
  end if;
  if p_launcher is not null and jsonb_typeof(p_launcher->'launch_model') = 'boolean' then
    v_lm := p_launcher->'launch_model';
  end if;
  if p_launcher is not null and jsonb_typeof(p_launcher->'launch_model_vendors') = 'array' then
    select coalesce(jsonb_agg(e order by o), '[]'::jsonb) into v_lv
      from (
        select e, o from jsonb_array_elements(p_launcher->'launch_model_vendors') with ordinality as t(e, o)
        where jsonb_typeof(e) = 'string' and e #>> '{}' ~ '^[a-z]{1,16}$'
        order by o limit 12
      ) s;
  end if;
  update relay.nodes set launcher = case when p_launcher is null then null else jsonb_build_object(
      'profiles', p_launcher->'profiles', 'cwd_allow', p_launcher->'cwd_allow',
      'max_per_hour', least(greatest(coalesce((p_launcher->>'max_per_hour')::int, 6), 1), 20))
      || case when v_pi is null then '{}'::jsonb else jsonb_build_object('pi_models', v_pi) end
      || case when v_models is null then '{}'::jsonb else jsonb_build_object('models', v_models) end
      || case when v_lm is null then '{}'::jsonb else jsonb_build_object('launch_model', v_lm) end
      || case when v_lv is null then '{}'::jsonb else jsonb_build_object('launch_model_vendors', v_lv) end end,
    launcher_at = now()
  where id = p_node;
  return jsonb_build_object('ok', true);
end;
$function$;

commit;
