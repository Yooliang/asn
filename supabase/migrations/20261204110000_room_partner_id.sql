-- #2479 B6 群組成員與叫醒紀錄存夥伴編號；群組回應帶編號。只加不刪，舊版用戶端照常可用。
--  1. relay.room_members、relay.room_wakes 各多一欄 partner_id（可空、沒有預設值）。舊列不回填、不轉換，原樣放著。
--  2. relay.room_member_partner(成員鍵)：「節點~視窗名」經 relay.partner_resolve（只認目前的名字）換成夥伴編號；
--     真人（~owner、~u:帳號）、只有節點的舊成員、沒有夥伴資料的視窗回空。名字換編號仍只有 partner_resolve 這一支。
--  3. 寫入時由資料庫填（trigger）：成員新增時算一次；離開後加回來（left_at 從有值變空）重算一次；其餘更新（改名）不碰，
--     所以改名後存的編號不變、仍是同一位。叫醒紀錄新增時算一次。算失敗只記資料庫警告，不擋加入群組與叫醒。
--  4. relay.room_members_view：同租戶讀者看到的視窗成員多帶 partner_id（存的優先，舊列沒存就照名字現查）；
--     外部帳號的讀者拿到的成員（鍵 x:…）不帶，不外洩別人的夥伴編號；真人與沒有夥伴資料的視窗沒有這個鍵。其餘欄位與上一版（20261025000000）相同。
--  5. public.asn_relay_group_list：「我的成員」（mine）每筆多帶 partner_id（同上規則）。其餘與上一版（20261023170100）相同。
--     成員清單（members）走第 4 點的函式，所以群組清單、成員清單兩處都帶。
-- 舊版用戶端多一個鍵會略過。叫醒額度（每位每群組每小時 10 次、每位全部群組每小時 30 次）仍用 target 計算，沒有改。
-- 結構只加欄位、函式與 trigger：不改主鍵、不刪欄、套用時不轉換、不刪任何既有資料。security definer、search_path、權限照原函式。
-- 部署順序：先本 migration、再 relay 函式（Edge 只多一個型別欄位，沒有行為改變；舊 relay 函式照常可用）。
-- 回復：supabase/rollback/20261204110000_room_partner_id_down.sql（兩支函式換回上一版、拿掉 trigger 與輔助函式；欄位與已存的編號保留）
begin;

alter table relay.room_members add column if not exists partner_id text;
alter table relay.room_wakes add column if not exists partner_id text;

-- 成員鍵（節點~視窗名）→ 夥伴編號。只認目前的名字；不是視窗鍵或沒有夥伴資料回空
create or replace function relay.room_member_partner(p_member text)
 returns text
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select case when p_member is not null and p_member !~ '^~' and position('~' in p_member) > 1
    then relay.partner_resolve(split_part(p_member, '~', 1), substr(p_member, position('~' in p_member) + 1), true)
  end;
$function$;
revoke all on function relay.room_member_partner(text) from public, anon, authenticated;

-- 成員新增、離開後加回來時填夥伴編號（附帶資料：算失敗不擋加入群組）
create or replace function relay.room_members_fill_partner()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  begin
    if tg_op = 'INSERT' then
      new.partner_id := coalesce(new.partner_id, relay.room_member_partner(new.member));
    elsif old.left_at is not null and new.left_at is null then
      new.partner_id := relay.room_member_partner(new.member);
    end if;
  exception when others then
    raise warning '群組成員夥伴編號計算失敗 sqlstate=%', sqlstate;
  end;
  return new;
end;
$function$;
revoke all on function relay.room_members_fill_partner() from public, anon, authenticated;

drop trigger if exists room_members_fill_partner on relay.room_members;
create trigger room_members_fill_partner before insert or update of left_at on relay.room_members
  for each row execute function relay.room_members_fill_partner();

-- 叫醒紀錄新增時填夥伴編號
create or replace function relay.room_wakes_fill_partner()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  begin
    new.partner_id := coalesce(new.partner_id, relay.room_member_partner(new.target));
  exception when others then
    raise warning '叫醒紀錄夥伴編號計算失敗 sqlstate=%', sqlstate;
  end;
  return new;
end;
$function$;
revoke all on function relay.room_wakes_fill_partner() from public, anon, authenticated;

drop trigger if exists room_wakes_fill_partner on relay.room_wakes;
create trigger room_wakes_fill_partner before insert on relay.room_wakes
  for each row execute function relay.room_wakes_fill_partner();

-- relay.room_members_view(text,uuid)（原定義：20261025000000_room_member_presence.sql）
create or replace function relay.room_members_view(p_room text, p_reader uuid)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select coalesce(jsonb_agg(
    case when x.mt is not distinct from p_reader then jsonb_build_object(
      'key', x.member,
      'name', relay.room_display_name(p_room, x.member),
      'role', x.role,
      'kind', case when x.member = '~owner' or x.member like '~u:%' then 'owner'
                   when position('~' in x.member) > 0 then 'window'
                   else coalesce(x.nkind, 'other') end,
      'node_role', case when x.member = '~owner' or x.member like '~u:%' then 'owner' else coalesce(x.nrole, 'member') end,
      'joined_via', x.joined_via,
      'member_kind', case when x.member = '~owner' or x.member like '~u:%' then 'human' else 'ai' end,
      'owner_name', relay.room_owner_name(x.member, x.rt),
      'label', case when x.member = '~owner' or x.member like '~u:%' then relay.room_display_name(p_room, x.member)
                    else relay.room_display_name(p_room, x.member) || '（' || coalesce(relay.room_owner_name(x.member, x.rt), '?') || '）' end,
      'display_label', relay.room_display_label(p_room, x.member, p_reader, x.rt, not (x.member = '~owner' or x.member like '~u:%')),
      'allow_others', case when x.member = '~owner' or x.member like '~u:%' then null else x.allow_others end,
      'mine', true) || relay.room_member_presence(x.member) || jsonb_strip_nulls(jsonb_build_object('partner_id', x.pid))
    else jsonb_build_object(
      'key', 'x:' || x.member_ref::text,
      'name', relay.room_display_name(p_room, x.member),
      'role', x.role,
      'kind', case when x.member = '~owner' or x.member like '~u:%' then 'human' else 'ai' end,
      'member_kind', case when x.member = '~owner' or x.member like '~u:%' then 'human' else 'ai' end,
      'owner_name', relay.room_owner_name(x.member, x.rt),
      'label', case when x.member = '~owner' or x.member like '~u:%' then relay.room_display_name(p_room, x.member)
                    else relay.room_display_name(p_room, x.member) || '（' || coalesce(relay.room_owner_name(x.member, x.rt), '?') || '）' end,
      'display_label', relay.room_display_label(p_room, x.member, p_reader, x.rt, not (x.member = '~owner' or x.member like '~u:%')),
      'allow_others', case when x.member = '~owner' or x.member like '~u:%' then null else x.allow_others end,
      'mine', false) || relay.room_member_presence(x.member)
    end order by x.joined_at, x.member), '[]'::jsonb)
  from (
    select m.member, m.member_ref, m.role, m.joined_at, m.joined_via, r.tenant_id as rt,
           relay.member_tenant(m.member, r.tenant_id) as mt, n.kind as nkind, n.role as nrole, m.allow_others,
           coalesce(m.partner_id, relay.room_member_partner(m.member)) as pid
    from relay.room_members m
    join relay.rooms r on r.id = m.room_id
    left join relay.nodes n on n.id = split_part(m.member, '~', 1) and m.member not like '~%'
    where m.room_id = p_room and m.left_at is null
  ) x;
$function$;

-- public.asn_relay_group_list(text,boolean,uuid)（原定義：20261023170100_groups_p1a_rooms.sql）
create or replace function public.asn_relay_group_list(p_node text, p_owner boolean, p_signed_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_out jsonb;
  v_t uuid := relay.node_tenant(p_node);
  v_u uuid := relay.signed_user(p_node, p_signed_user);
begin
  if p_owner and not relay.room_actor_is_owner(p_node) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'name', r.name, 'created_at', r.created_at, 'last_seq', r.last_seq, 'auto_prefixes', to_jsonb(r.auto_prefixes),
    'last_at', lm.at, 'last_from', relay.room_ext_key(r.id, lm.from_member, v_t, r.tenant_id),
    'last_from_name', case when lm.from_member is null then null else relay.room_display_name(r.id, lm.from_member) end,
    'last_body', left(lm.body, 120),
    'external', relay.room_has_external(r.id),
    'is_host', v_u is not null and relay.room_host(r.id) = v_u,
    'mine', (select coalesce(jsonb_agg(jsonb_build_object(
        'member', rm.member, 'read_seq', rm.read_seq,
        'unread', (select count(*) from relay.room_messages m
                   where m.room_id = r.id and m.seq > greatest(rm.read_seq, rm.visible_from_seq) and m.from_member <> rm.member
                     and not m.is_seed and m.from_kind is distinct from 'system')
      ) || jsonb_strip_nulls(jsonb_build_object('partner_id', coalesce(rm.partner_id, relay.room_member_partner(rm.member)))) order by rm.member), '[]'::jsonb)
      from relay.room_members rm
      where rm.room_id = r.id and rm.left_at is null
        and relay.room_member_is_mine(rm.member, p_node, p_owner, v_u, r.tenant_id, v_t)),
    'members', relay.room_members_view(r.id, v_t)
  ) order by coalesce(lm.at, r.created_at) desc), '[]'::jsonb)
  into v_out
  from relay.rooms r
  left join lateral (
    select m.at, m.from_member, m.body from relay.room_messages m
    where m.room_id = r.id
      and m.seq > coalesce((select min(rm.visible_from_seq) from relay.room_members rm
                            where rm.room_id = r.id and rm.left_at is null
                              and relay.room_member_is_mine(rm.member, p_node, p_owner, v_u, r.tenant_id, v_t)), 0)
    order by m.seq desc limit 1
  ) lm on true
  where r.archived_at is null
    and exists (
      select 1 from relay.room_members rm
      where rm.room_id = r.id and rm.left_at is null
        and relay.room_member_is_mine(rm.member, p_node, p_owner, v_u, r.tenant_id, v_t)
    );
  return jsonb_build_object('rooms', v_out);
end;
$function$;
revoke all on function public.asn_relay_group_list(text, boolean, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_group_list(text, boolean, uuid) to service_role;

commit;
