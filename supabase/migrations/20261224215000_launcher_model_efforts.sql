begin;

create or replace function relay.sanitize_launcher_models(p_models jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
  r record;
  m record;
  v_out jsonb := '[]'::jsonb;
  v_seen text[] := '{}';
  v_list jsonb;
  v_n int;
  v_stale text; v_code text; v_age text; v_partial text; v_models text;
  v_o jsonb;
  v_efforts jsonb;
begin
  if p_models is null or jsonb_typeof(p_models) <> 'array' then
    return null;
  end if;
  for r in select e, o from jsonb_array_elements(p_models) with ordinality as t(e, o) order by o loop
    exit when jsonb_array_length(v_out) >= 8;
    continue when jsonb_typeof(r.e) is distinct from 'object';
    continue when jsonb_typeof(r.e->'vendor') is distinct from 'string'
               or (r.e->>'vendor') !~ '^[a-z][a-z0-9-]{0,19}$';
    continue when jsonb_typeof(r.e->'status') is distinct from 'string'
               or (r.e->>'status') not in ('ok', 'unavailable', 'error', 'pending');
    v_stale := jsonb_typeof(r.e->'stale');
    continue when v_stale is not null and v_stale not in ('null', 'boolean');
    v_code := jsonb_typeof(r.e->'code');
    continue when v_code is not null and v_code <> 'null' and (
         v_code <> 'string'
      or (r.e->>'code') not in ('ok', 'not_installed', 'not_logged_in', 'timeout', 'too_large', 'parse_failed', 'spawn_failed', 'unsupported'));
    v_age := jsonb_typeof(r.e->'age_s');
    continue when v_age is not null and v_age <> 'null' and (
         v_age <> 'number'
      or (r.e->>'age_s') !~ '^[0-9]{1,8}$'
      or (r.e->>'age_s')::bigint > 31536000);
    v_partial := jsonb_typeof(r.e->'partial');
    continue when v_partial is not null and v_partial not in ('null', 'boolean');
    v_models := jsonb_typeof(r.e->'models');
    continue when v_models is not null and v_models not in ('null', 'array');
    continue when (r.e->>'vendor') = any(v_seen);

    v_list := '[]'::jsonb;
    v_n := 0;
    if v_models = 'array' then
      for m in select x from jsonb_array_elements(r.e->'models') with ordinality as t2(x, xo) order by xo loop
        exit when v_n >= 200;
        continue when jsonb_typeof(m.x) is distinct from 'object';
        continue when jsonb_typeof(m.x->'id') is distinct from 'string' or not relay.valid_model_id(m.x->>'id');
        continue when jsonb_typeof(m.x->'name') is distinct from 'string'
                   or char_length(m.x->>'name') not between 1 and 80
                   or (m.x->>'name') ~ '[\u0001-\u001f\u007f-\u009f\U000000ad\U00000600-\U00000605\U0000061c\U000006dd\U0000070f\U00000890-\U00000891\U000008e2\U0000180e\U0000200b-\U0000200f\U0000202a-\U0000202e\U00002060-\U00002064\U00002066-\U0000206f\U0000feff\U0000fff9-\U0000fffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0001\U000e0020-\U000e007f]';
        v_list := v_list || jsonb_build_array(jsonb_build_object('id', m.x->>'id', 'name', m.x->>'name'));
        v_n := v_n + 1;
      end loop;
    end if;

    v_efforts := '{}'::jsonb;
    if jsonb_typeof(r.e->'efforts') = 'object' then
      select coalesce(jsonb_object_agg(k.id, k.levels), '{}'::jsonb) into v_efforts from (
        select x->>'id' as id, (
          select jsonb_agg(s.l order by s.lo) from (
            select l, lo from jsonb_array_elements(case when jsonb_typeof(r.e->'efforts'->(x->>'id')) = 'array' then r.e->'efforts'->(x->>'id') else '[]'::jsonb end) with ordinality as t3(l, lo)
            where jsonb_typeof(l) = 'string' and (l #>> '{}') ~ '^[a-z]{1,16}$'
            order by lo limit 12) s) as levels
        from jsonb_array_elements(v_list) as t4(x)) k
      where k.levels is not null;
    end if;

    v_o := jsonb_build_object('vendor', r.e->>'vendor', 'status', r.e->>'status');
    if v_stale = 'boolean' then v_o := v_o || jsonb_build_object('stale', r.e->'stale'); end if;
    if v_code = 'string' then v_o := v_o || jsonb_build_object('code', r.e->>'code'); end if;
    if v_age = 'number' then v_o := v_o || jsonb_build_object('age_s', (r.e->>'age_s')::bigint); end if;
    if v_partial = 'boolean' and (r.e->>'partial')::boolean then v_o := v_o || jsonb_build_object('partial', true); end if;
    if v_efforts <> '{}'::jsonb then v_o := v_o || jsonb_build_object('efforts', v_efforts); end if;
    v_o := v_o || jsonb_build_object('models', v_list);
    v_out := v_out || jsonb_build_array(v_o);
    v_seen := v_seen || (r.e->>'vendor');
  end loop;
  return v_out;
end;
$function$;
revoke all on function relay.sanitize_launcher_models(jsonb) from public;

commit;
