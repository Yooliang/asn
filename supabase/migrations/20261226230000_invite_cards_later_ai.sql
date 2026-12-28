begin;

create or replace function relay.room_ai_invited_cards()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
declare
  v_node text := split_part(new.member, '~', 1);
  v_pid text;
  v_first boolean;
begin
  if new.left_at is not null or position('~' in new.member) < 2 or (tg_op = 'UPDATE' and old.left_at is null) then return null; end if;
  v_pid := coalesce(new.partner_id, relay.room_member_partner(new.member));
  v_first := tg_op = 'INSERT' and not exists (
    select 1 from relay.room_members o where o.room_id = new.room_id and o.partner_id = v_pid and o.member <> new.member);
  insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards)
  select p.partner_id, i.used_by_user, v_node, coalesce(i.ask_cards, 0), coalesce(i.exec_cards, 0)
    from relay.partners p
    join (select distinct on (x.used_by_user) x.used_by_user, x.ask_cards, x.exec_cards
            from relay.person_invites x
           where x.result_room = new.room_id and x.created_by_user = relay.ai_owner(v_node) and x.used_by_user is not null
           order by x.used_by_user, x.used_at desc) i on i.ask_cards is not null or i.exec_cards is not null
   where p.partner_id = v_pid
     and relay.room_human_member(new.room_id, i.used_by_user) is not null
  on conflict (ai_partner, user_id) do update
    set ask_cards = relay.ai_cards.ask_cards + excluded.ask_cards,
        exec_cards = relay.ai_cards.exec_cards + excluded.exec_cards,
        updated_at = now()
    where v_first;
  return null;
end;
$function$;
revoke all on function relay.room_ai_invited_cards() from public, anon, authenticated;

drop trigger if exists room_members_invited_cards on relay.room_members;
create trigger room_members_invited_cards after insert or update of left_at on relay.room_members
  for each row execute function relay.room_ai_invited_cards();

commit;
