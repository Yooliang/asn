begin;
set local lock_timeout = '5s';

create temporary table fixed_at_6923 on commit drop as select null::timestamptz as at;

do $$
begin
  if (select at from fixed_at_6923) is null then
    raise exception '先把第四行的 null 換成 20261224460000_partner_succeed_rooms.sql 部署到正式庫的時間（照部署紀錄填，拿不準寧可填早），例如 ''2026-12-24 15:00+08''::timestamptz';
  end if;
  if exists (select 1 from relay.room_card_log where actor = 'oneoff-6923') then
    raise exception '這支已經正式跑過一次（張數紀錄裡有 oneoff-6923），再跑會把之後用掉的張數補回去，停下';
  end if;
end $$;

create temporary table gone_6923 on commit drop as
  select distinct on (h.replaced_id) h.replaced_id as old_id, h.partner_id as new_id, h.from_node, h.to_node, h.to_name, h.at,
         p.node as now_node, t.owner_user as owner, t.card_ask_default, t.card_exec_default
    from relay.partner_handovers h
    join relay.partners p on p.partner_id = h.partner_id
    left join relay.tenants t on t.id = p.tenant_id
   where h.replaced_id is not null
     and h.at < (select at from fixed_at_6923)
     and not exists (select 1 from relay.partners o where o.partner_id = h.replaced_id)
   order by h.replaced_id, h.at desc;

create temporary table seats_6923 on commit drop as
  select g.old_id, m.room_id, m.member, m.joined_at, m.left_at, m.partner_id = g.old_id as unmoved
    from gone_6923 g
    join relay.room_members m
      on m.partner_id = g.old_id
      or (m.partner_id = g.new_id and m.member = g.to_node || '~' || g.to_name and m.joined_at < g.at and g.from_node is distinct from g.to_node);

create temporary table lost_6923 on commit drop as
with gifts as (
  select distinct s.old_id, i.used_by_user as user_id, i.id, i.result_room as room_id, i.used_at, coalesce(i.ask_cards, 0) as ask, coalesce(i.exec_cards, 0) as exec
    from seats_6923 s
    join gone_6923 g on g.old_id = s.old_id
    join relay.person_invites i on i.result_room = s.room_id and i.used_at >= s.joined_at
     and (s.left_at is null or i.used_at < s.left_at) and (s.unmoved or i.used_at < g.at)
     and i.created_by_user = g.owner
   where i.ask_cards is not null or i.exec_cards is not null
), logs as (
  select g.old_id, substr(l.member, 4)::uuid as user_id, l.room_id, l.card, l.remaining, l.at, l.id
    from gone_6923 g
    join relay.room_card_log l
      on l.ai_partner = g.old_id or (l.ai_partner = g.new_id and l.ai_node = g.to_node and l.at < g.at and g.from_node is distinct from g.to_node)
   where l.member ~ '^~u:[0-9a-f-]{36}$'
), who as (
  select old_id, user_id, min(room_id) as room_id from (select old_id, user_id, room_id from gifts union all select old_id, user_id, room_id from logs) x group by old_id, user_id
), kinds as (
  select w.old_id, w.user_id, w.room_id, k.card, z.remaining as last_left, z.at as last_at,
         (select min(l.at) from logs l where l.old_id = w.old_id and l.user_id = w.user_id) as first_log,
         (select min(f.used_at) from gifts f where f.old_id = w.old_id and f.user_id = w.user_id) as first_gift
    from who w cross join (values ('ask'), ('exec')) k(card)
    left join lateral (select l.remaining, l.at from logs l
                        where l.old_id = w.old_id and l.user_id = w.user_id and l.card = k.card order by l.id desc limit 1) z on true
), sums as (
  select k.old_id, k.user_id, k.room_id, k.card,
         case when k.last_at is not null then k.last_left
              when k.first_log < coalesce(k.first_gift, 'infinity') then
                (select coalesce(case when k.card = 'ask' then g.card_ask_default else g.card_exec_default end, relay.card_system_default(k.card))
                   from gone_6923 g where g.old_id = k.old_id)
              else 0 end
         + coalesce((select sum(case when k.card = 'ask' then f.ask else f.exec end) from gifts f
                      where f.old_id = k.old_id and f.user_id = k.user_id and f.used_at > coalesce(k.last_at, '-infinity')), 0) as n
    from kinds k
)
select g.old_id, g.new_id, g.at, g.now_node, s.user_id, min(s.room_id) as room_id, exists (select 1 from auth.users u where u.id = s.user_id) as user_alive,
       max(s.n) filter (where s.card = 'ask')::int as ask, max(s.n) filter (where s.card = 'exec')::int as exec,
       c.ask_cards as now_ask, c.exec_cards as now_exec
  from sums s join gone_6923 g on g.old_id = s.old_id
  left join relay.ai_cards c on c.ai_partner = g.new_id and c.user_id = s.user_id
 group by g.old_id, g.new_id, g.at, g.now_node, s.user_id, c.ask_cards, c.exec_cards;

select 'gone_6923 舊版接手被換掉的編號' as what, count(*) as n from gone_6923
union all
select 'seats_6923 成員列還指舊編號', count(*) from seats_6923 where unmoved
union all
select 'seats_6923 成員列已被自動接上搬走', count(*) from seats_6923 where not unmoved
union all
select 'lost_6923 要補張數的人', count(*) from lost_6923
union all
select 'lost_6923 補之前已經有一份張數（取較大）', count(*) from lost_6923 where now_ask is not null
union all
select 'lost_6923 受邀者帳號已刪，不補', count(*) from lost_6923 where not user_alive;

select * from lost_6923 order by new_id, user_id;

select '邀請比 AI 這次加入群組早，可能是移出再加回，沒有自動補' as why, s.old_id, s.room_id, i.used_by_user, i.ask_cards, i.exec_cards
  from seats_6923 s join gone_6923 g on g.old_id = s.old_id
  join relay.person_invites i on i.result_room = s.room_id and i.used_at < s.joined_at and i.created_by_user = g.owner
 where i.ask_cards is not null or i.exec_cards is not null
union all
select '成員列已被自動接上搬走，邀請在接手之後才接受，分不出有沒有給到，沒有自動補', s.old_id, s.room_id, i.used_by_user, i.ask_cards, i.exec_cards
  from seats_6923 s join gone_6923 g on g.old_id = s.old_id
  join relay.person_invites i on i.result_room = s.room_id and i.used_at >= g.at and i.created_by_user = g.owner
 where not s.unmoved and (s.left_at is null or i.used_at < s.left_at) and (i.ask_cards is not null or i.exec_cards is not null)
union all
select '同一台電腦換視窗接手，成員列已不指舊編號，分不出是誰的，沒有自動補', g.old_id, m.room_id, i.used_by_user, i.ask_cards, i.exec_cards
  from gone_6923 g
  join relay.room_members m on m.partner_id = g.new_id and m.member = g.to_node || '~' || g.to_name and m.joined_at < g.at
  join relay.person_invites i on i.result_room = m.room_id and i.used_at >= m.joined_at and i.created_by_user = g.owner
 where g.from_node is not distinct from g.to_node and (i.ask_cards is not null or i.exec_cards is not null)
union all
select '成員列沒有記編號（早期建的群組），沒有自動補', g.old_id, m.room_id, i.used_by_user, i.ask_cards, i.exec_cards
  from gone_6923 g
  join relay.room_members m on m.partner_id is null and m.member = g.to_node || '~' || g.to_name and m.joined_at < g.at
  join relay.person_invites i on i.result_room = m.room_id and i.used_at >= m.joined_at and i.created_by_user = g.owner
 where i.ask_cards is not null or i.exec_cards is not null
 order by 2, 3;

select m.room_id, m.member, g.old_id, g.new_id from relay.room_members m join gone_6923 g on g.old_id = m.partner_id
 where exists (select 1 from relay.room_members k where k.room_id = m.room_id and k.partner_id = g.new_id and k.left_at is null)
 order by m.room_id, m.member;

update relay.room_members m set partner_id = g.new_id from gone_6923 g
 where m.partner_id = g.old_id and m.member not like '~%'
   and not exists (select 1 from relay.room_members k where k.room_id = m.room_id and k.partner_id = g.new_id and k.left_at is null);

select relay.partner_cards_move(g.old_id, g.new_id) from gone_6923 g order by g.old_id;

insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards)
  select new_id, user_id, now_node, max(ask), max(exec) from lost_6923 where user_alive group by new_id, user_id, now_node
  on conflict (ai_partner, user_id) do update
    set ask_cards = greatest(relay.ai_cards.ask_cards, excluded.ask_cards),
        exec_cards = greatest(relay.ai_cards.exec_cards, excluded.exec_cards), updated_at = now();

insert into relay.room_card_log (room_id, member, ai_node, ai_partner, card, action, amount, remaining, seq, actor)
  select r.room_id, '~u:' || c.user_id::text, c.ai_node, c.ai_partner, k.card, 'set', v.n, v.n, null, 'oneoff-6923'
    from (select new_id, user_id, min(room_id) as room_id from lost_6923 where user_alive group by new_id, user_id) r
    join relay.ai_cards c on c.ai_partner = r.new_id and c.user_id = r.user_id
   cross join (values ('ask'), ('exec')) k(card)
   cross join lateral (select case k.card when 'ask' then c.ask_cards else c.exec_cards end as n) v;

commit;
