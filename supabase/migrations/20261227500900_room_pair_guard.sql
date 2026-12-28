begin;

set local lock_timeout = '5s';

create or replace function relay.rooms_pair_guard() returns trigger
 language plpgsql security definer set search_path to ''
as $function$
begin
  if new.kind is distinct from old.kind or exists (
    select 1 from relay.rooms r
     where r.id = new.id
       and (array[r.pair_a, r.pair_b]::text[] is distinct from (select array_agg(m.identity::text order by m.identity) from relay.room_members m where m.room_id = r.id)
            or exists (select 1 from relay.room_messages t where t.room_id = r.id and t.from_identity not in (r.pair_a, r.pair_b)))) then
    raise exception 'pair_ends_fixed' using errcode = 'check_violation';
  end if;
  return null;
end;
$function$;
revoke all on function relay.rooms_pair_guard() from public, anon, authenticated, service_role;

create constraint trigger rooms_pair_guard after update of kind, pair_a, pair_b on relay.rooms
  deferrable initially deferred for each row
  when ((old.kind, old.pair_a, old.pair_b) is distinct from (new.kind, new.pair_a, new.pair_b))
  execute function relay.rooms_pair_guard();

commit;
