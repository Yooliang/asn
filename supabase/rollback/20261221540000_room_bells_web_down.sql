begin;

create or replace function relay.room_bells(p_room text)
 returns text[] language sql stable security definer set search_path to ''
as $function$
  select coalesce(array_agg(distinct n.bell_topic), array[]::text[])
  from relay.room_members rm
  join relay.nodes n on n.status = 'active' and coalesce(n.kind, '') <> 'web' and (
       (rm.member not like '~%' and n.id = split_part(rm.member, '~', 1))
    or (rm.member like '~u:%' and n.owner_user::text = substr(rm.member, 4)))
  where rm.room_id = p_room and rm.left_at is null;
$function$;

commit;
