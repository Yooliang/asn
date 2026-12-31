begin;

do $patch$
declare
  v_fn oid;
  v_def text;
  v_count integer := 0;
  v_narrow constant text := $q$p_model !~ '^[A-Za-z0-9._\[\]-]{1,60}$'$q$;
  v_unified constant text := 'p_model is not null and not relay.valid_model_id(p_model)';
begin
  for v_fn in
    select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'asn_relay_partner_op'
  loop
    v_def := pg_get_functiondef(v_fn);
    if char_length(v_def) - char_length(replace(v_def, v_unified, '')) <> char_length(v_unified) then
      raise exception 'asn_relay_partner_op: model check not found exactly once';
    end if;
    execute replace(v_def, v_unified, v_narrow);
    v_count := v_count + 1;
  end loop;
  if v_count <> 1 then
    raise exception 'asn_relay_partner_op: expected one function, found %', v_count;
  end if;
end;
$patch$;

update relay.partner_ops set status = 'failed', detail = 'expired', done_at = now()
  where status in ('pending', 'taken') and char_length(model) > 60;

alter table relay.partner_ops drop constraint if exists partner_ops_model_check;
alter table relay.partner_ops add constraint partner_ops_model_check check (model is null or char_length(model) between 1 and 60) not valid;

commit;
