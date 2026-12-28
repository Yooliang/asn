begin;

set local lock_timeout = '5s';

create table if not exists relay.mail_tip_texts (
  v integer not null,
  catalog jsonb not null,
  at timestamptz not null default now(),
  constraint mail_tip_texts_pkey primary key (v),
  constraint mail_tip_texts_v_check check (v > 0 and catalog->'v' = to_jsonb(v))
);
alter table relay.mail_tip_texts enable row level security;
revoke all on relay.mail_tip_texts from public, anon, authenticated;

create or replace function relay.mail_tip_texts_keep()
 returns trigger language plpgsql set search_path to ''
as $function$
begin
  raise exception 'mail_tip_texts is append-only';
end;
$function$;
revoke all on function relay.mail_tip_texts_keep() from public, anon, authenticated;
drop trigger if exists mail_tip_texts_keep on relay.mail_tip_texts;
create trigger mail_tip_texts_keep before update or delete on relay.mail_tip_texts for each row execute function relay.mail_tip_texts_keep();

insert into relay.mail_tip_texts (v, catalog) values (1, $tips${"v":1,"fixed":{"head":"[ASN 提示 固定]","about":"收發室寫的，不是寄件人說的話。第 {v} 版","common":[{"id":"background","skip":["auto"],"text":"你是 ASN 的聊天對象：耗時的工作（建置、全套測試、等 CI／審查／部署）交給子代理或背景做，自己只做輕的事、隨時能回信；不要在前景空等超過 2 分鐘。要想清楚的事，先回收到，定案後再寄一次。"},{"id":"who","text":"寄件人是誰、從哪一台寄，看「寄件人」那一行；稱呼對方用那裡的名字，不要念出節點代號。"},{"id":"address","skip":["auto"],"text":"問其他夥伴請用寄信。寄之前先查到完整位址（哪一台／哪一位），不要只憑名字猜。"},{"id":"secret","text":"信裡不要貼密碼、金鑰或一次性代碼。"}],"vendors":{"claude":["要請擁有者決定時，開一個分身（fork）去跳選項框，主視窗繼續做事；答案回來先確認前提沒變再照做，沒人按就結束分身。回覆擁有者要用 ```asn <編號> 區段包起來才會寄出，沒包的不寄，不要只打在終端上；回夥伴的信照舊用 asn_send（群組裡問的回在群組；事後的結果也是）。","不確定位址先用 asn_who 查；沒有這個工具就用 asn-cli who。","要本人給密碼或一次性代碼，用 asn-cli secret request，並用管線接給程式，不要印出來。"],"claude_no_mod":["要請擁有者決定時，開一個分身（fork）去跳選項框，主視窗繼續做事；答案回來先確認前提沒變再照做，沒人按就結束分身。這個視窗沒有載入 ASN 外掛，沒有 asn_send，用 ```asn <編號> 區段包起來也不會寄出；回覆擁有者與回夥伴的信一律用這封信給的 asn-cli 指令寄回，不要只打在終端上（群組裡問的回在群組；事後的結果也是）。","要本人給密碼或一次性代碼，用 asn-cli secret request，並用管線接給程式，不要印出來。"],"pi":["要請擁有者決定時可以用選項框（電腦與手機都會顯示；沒人按時你會一直停在那一步）。","不確定位址先用 asn_who 查；沒有這個工具就用 asn-cli who。","要本人給密碼或一次性代碼，用 asn-cli secret request，並用管線接給程式，不要印出來。"],"auto":["你這一輪最後的回答會原樣寄回給對方：做完再回，不要只回做到一半的東西。"],"cloud":["不確定位址先查 list（好友名單）。","要本人給密碼或金鑰，請他設成這個平台的秘密環境變數，設好只告訴你名稱。"],"muse":["不確定位址先查好友名單。","要本人給密碼或金鑰，請他在你這台的安全保管裡設好，只告訴你名稱。"]}},"changing":{"head":"[ASN 提示 變動]","about":"這封信當時的狀況，{at}（台北時間）記的","acts":{"nudge":"對方在呼叫你：先回一個震動（寄一封內文只有「（你的名字 傳送了一個震動）」的信）。再想一下有沒有需要向對方報告的事——目前進度、卡住的地方、等對方決定的事；有的話另外寄一封簡短的信，沒有就只回震動。","voice":"這封是語音辨識的文字，可能有錯字或同音字（夥伴名稱尤其容易，例如「正見」變「政見」）；意思不確定請先複述確認，做了收不回來的事先問過再做","call":"語音通話中，請簡短口語回答；談完了想結束通話，就在回覆最後單獨一行寫〔結束通話〕","group":"群組裡點名夥伴，照抬頭和名單上的樣子寫成 @名字（設備名）；好幾台有同名的，這樣才點得到對的那一位。"},"status":{"from":"寄件的「{name}」","self":"你自己","quota":{"ok":"額度還夠","exhausted":"額度用完了，{resets} 恢復","exhausted_no_reset":"額度用完了，不知道何時恢復","stale":"額度資料太舊，不確定","unknown":"查不到額度"},"state":{"idle":"閒著","busy":"正在忙","waiting":"正在等人回答","offline":"不在線"},"line":"{who}：{quota}","line_with_state":"{who}：{quota}，{state}","late":"交給你的時候（{at}）又看了一次："}},"foot":"[ASN 提示結束]"}$tips$::jsonb) on conflict (v) do nothing;

create table if not exists relay.mail_tips (
  id bigint generated always as identity,
  mail_id uuid,
  room_id text,
  room_seq bigint,
  partner_id text not null,
  v integer not null,
  at timestamptz not null default now(),
  vendor text not null,
  acts text[] not null default '{}'::text[],
  status jsonb not null default '[]'::jsonb,
  constraint mail_tips_pkey primary key (id),
  constraint mail_tips_ref_check check ((mail_id is not null and room_id is null and room_seq is null) or (mail_id is null and room_id is not null and room_seq is not null)),
  constraint mail_tips_mail_fkey foreign key (mail_id) references relay.messages(id) on delete cascade,
  constraint mail_tips_room_fkey foreign key (room_id, room_seq) references relay.room_messages(room_id, seq) on update cascade on delete cascade,
  constraint mail_tips_v_fkey foreign key (v) references relay.mail_tip_texts(v)
);
create unique index if not exists mail_tips_mail_key on relay.mail_tips (mail_id) where mail_id is not null;
create unique index if not exists mail_tips_room_key on relay.mail_tips (room_id, room_seq, partner_id) where room_id is not null;
alter table relay.mail_tips enable row level security;
revoke all on relay.mail_tips from public, anon, authenticated;

create or replace function relay.mail_tip_time(p_at timestamptz)
 returns text language plpgsql stable set search_path to ''
as $function$
begin
  return to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
end;
$function$;
revoke all on function relay.mail_tip_time(timestamptz) from public, anon, authenticated;

create or replace function relay.mail_tip_acts(p_body text, p_voice boolean, p_group boolean)
 returns text[] language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_first text := btrim(split_part(left(p_body, 1000), E'\n', 1), E' \t\r');
  v_second text := btrim(split_part(left(p_body, 1000), E'\n', 2), E' \t\r');
  v_out text[] := '{}';
begin
  if v_first ~ '^（.{1,80} 傳送了一個震動）$'
     and (v_second = '想回應的話，就回一個震動：寄一封內文只有「（你的名字 傳送了一個震動）」的信，不用另外回信。'
          or exists (select 1 from relay.mail_tip_texts t where t.catalog->'changing'->'acts'->>'nudge' = v_second)) then
    v_out := v_out || 'nudge'::text;
  end if;
  if coalesce(p_voice, false) then
    v_out := v_out || 'voice'::text;
  end if;
  if v_first = '（語音通話中，請簡短口語回答）'
     or (left(v_first, 6) = '（語音通話中' and exists (select 1 from relay.mail_tip_texts t where '（' || (t.catalog->'changing'->'acts'->>'call') || '）' = v_first)) then
    v_out := v_out || 'call'::text;
  end if;
  if p_group then
    v_out := v_out || 'group'::text;
  end if;
  return v_out;
end;
$function$;
revoke all on function relay.mail_tip_acts(text, boolean, boolean) from public, anon, authenticated;

create or replace function relay.mail_tip_person(p_partner text, p_quotas jsonb default '{}'::jsonb)
 returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_owner uuid;
  v_vendor text;
  v_state text;
  v_account text;
begin
  if p_partner is null then
    return null;
  end if;
  select case when n.status = 'active' and n.owner_user is not null and public.asn_user_owns_node(n.owner_user, n.id) then n.owner_user end,
         case when n.kind = 'cloud' then case when p.engine = 'muse' then 'muse' else 'cloud' end
              when p.engine is null or p.engine = 'claude' then 'claude'
              when p.engine = 'pi' then 'pi'
              else 'auto' end,
         case when r.name is null then 'offline'
              when r.status in ('busy', 'background') then 'busy'
              when r.status in ('away', 'awaiting', 'waiting', 'waiting_user') then 'waiting'
              when r.status in ('idle', 'online', 'scheduled') then 'idle' end
    into v_owner, v_vendor, v_state
    from relay.partners p join relay.nodes n on n.id = p.node
    left join relay.roster r on r.node = p.node and r.name = p.current_name and r.seen_at > now() - relay.online_window()
   where p.partner_id = p_partner;
  if not found then
    return null;
  end if;
  v_account := coalesce((select jsonb_build_array(a.user_id, a.vendor, a.account)::text from relay.partner_account(p_partner) a), '');
  return jsonb_build_object('owner', v_owner, 'vendor', v_vendor, 'account', v_account,
    'side', jsonb_strip_nulls(jsonb_build_object('state', v_state)) || jsonb_build_object('quota', coalesce(p_quotas->v_account, public.asn_relay_partner_quota(p_partner))));
end;
$function$;
revoke all on function relay.mail_tip_person(text, jsonb) from public, anon, authenticated;

create or replace function relay.mail_tip_status(p_self jsonb, p_from jsonb, p_from_name text)
 returns jsonb language plpgsql immutable set search_path to ''
as $function$
begin
  return case when p_from->>'owner' = p_self->>'owner'
      then jsonb_build_array(jsonb_build_object('who', 'from', 'name', left(coalesce(p_from_name, ''), 60)) || (p_from->'side')) else '[]'::jsonb end
    || jsonb_build_array(jsonb_build_object('who', 'self') || (p_self->'side'));
end;
$function$;
revoke all on function relay.mail_tip_status(jsonb, jsonb, text) from public, anon, authenticated;

create or replace function relay.mail_tip_sender(p_mail relay.messages)
 returns text language plpgsql immutable set search_path to ''
as $function$
begin
  return case when p_mail.person_user is null and not p_mail.owner_signed and p_mail.kind is null
      and p_mail.from_partner_id is distinct from p_mail.to_partner_id then p_mail.from_partner_id end;
end;
$function$;
revoke all on function relay.mail_tip_sender(relay.messages) from public, anon, authenticated;

create or replace function relay.mail_tip_keep(p_mail relay.messages)
 returns void language plpgsql security definer set search_path to ''
as $function$
declare
  v_v integer := (select max(t.v) from relay.mail_tip_texts t);
  v_self jsonb := relay.mail_tip_person(p_mail.to_partner_id);
begin
  if v_v is null or v_self is null then
    return;
  end if;
  insert into relay.mail_tips (mail_id, partner_id, v, vendor, acts, status)
    values (p_mail.id, p_mail.to_partner_id, v_v, v_self->>'vendor', relay.mail_tip_acts(p_mail.body, p_mail.voice, false),
            relay.mail_tip_status(v_self, relay.mail_tip_person(relay.mail_tip_sender(p_mail)), p_mail.from_agent))
    on conflict do nothing;
end;
$function$;
revoke all on function relay.mail_tip_keep(relay.messages) from public, anon, authenticated;

create or replace function relay.room_tip_sender(p_msg relay.room_messages, p_partner text)
 returns text language plpgsql stable security definer set search_path to ''
as $function$
begin
  return case when p_msg.from_kind = 'ai' then nullif(relay.room_member_partner(p_msg.from_member), p_partner) end;
end;
$function$;
revoke all on function relay.room_tip_sender(relay.room_messages, text) from public, anon, authenticated;

create or replace function relay.room_tip_keep(p_msg relay.room_messages, p_partners text[])
 returns void language plpgsql security definer set search_path to ''
as $function$
declare
  v_v integer := (select max(t.v) from relay.mail_tip_texts t);
  v_acts text[];
  v_name text;
  v_from jsonb;
  v_self jsonb;
  v_pid text;
  v_quotas jsonb := '{}';
begin
  if v_v is null or cardinality(p_partners) = 0 then
    return;
  end if;
  v_acts := relay.mail_tip_acts(p_msg.body, false, true);
  v_from := relay.mail_tip_person(relay.room_tip_sender(p_msg, null));
  v_name := case when v_from is not null then relay.room_display_name(p_msg.room_id, p_msg.from_member) end;
  if v_from is not null then
    v_quotas := jsonb_build_object(v_from->>'account', v_from->'side'->'quota');
  end if;
  foreach v_pid in array p_partners loop
    v_self := relay.mail_tip_person(v_pid, v_quotas);
    continue when v_self is null;
    v_quotas := v_quotas || jsonb_build_object(v_self->>'account', v_self->'side'->'quota');
    insert into relay.mail_tips (room_id, room_seq, partner_id, v, vendor, acts, status)
      values (p_msg.room_id, p_msg.seq, v_pid, v_v, v_self->>'vendor', v_acts, relay.mail_tip_status(v_self, v_from, v_name))
      on conflict do nothing;
  end loop;
end;
$function$;
revoke all on function relay.room_tip_keep(relay.room_messages, text[]) from public, anon, authenticated;

create or replace function relay.messages_keep_tips()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
begin
  begin
    insert into relay.mail_tips (mail_id, partner_id, v, at, vendor, acts, status)
      select new.id, new.to_partner_id, k.v, k.at, k.vendor, k.acts, k.status
        from relay.dm_legacy_ids l join relay.mail_tips k on k.room_id = l.room_id and k.room_seq = l.seq
       where l.legacy_id = new.id order by k.at, k.id limit 1;
    if found or new.acked_at is not null then
      return null;
    end if;
    perform relay.mail_tip_keep(new);
  exception when others then
    raise warning 'mail tips failed sqlstate=%', sqlstate;
  end;
  return null;
end;
$function$;
revoke all on function relay.messages_keep_tips() from public, anon, authenticated;
drop trigger if exists messages_keep_tips on relay.messages;
create trigger messages_keep_tips after insert on relay.messages for each row
  when (new.to_partner_id is not null and (new.kind is null or new.kind not like 'sys:%'))
  execute function relay.messages_keep_tips();

create or replace function relay.room_messages_keep_tips()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
begin
  begin
    if new.is_seed or new.from_kind is not distinct from 'system' then
      return null;
    end if;
    perform relay.room_tip_keep(new, array(
      select coalesce(m.partner_id, relay.room_member_partner(m.member)) from relay.room_members m
       where m.room_id = new.room_id and m.left_at is null and m.member = any(new.mentions) and m.member <> all(new.suppressed)
         and m.member <> new.from_member and m.member not like '~%' and position('~' in m.member) > 1));
  exception when others then
    raise warning 'room tips failed sqlstate=%', sqlstate;
  end;
  return null;
end;
$function$;
revoke all on function relay.room_messages_keep_tips() from public, anon, authenticated;
drop trigger if exists room_messages_keep_tips on relay.room_messages;
create trigger room_messages_keep_tips after insert on relay.room_messages for each row
  when (cardinality(new.mentions) > 0)
  execute function relay.room_messages_keep_tips();

create or replace function relay.pair_tip_partner(p_msg relay.room_messages)
 returns text language sql stable security definer set search_path to ''
as $function$
  select substr(k.identity, 3) from relay.room_members k
   where k.room_id = (p_msg).room_id and k.identity is distinct from (p_msg).from_identity and k.identity like 'p:%'
     and (p_msg).legacy_id is not null and (p_msg).from_kind is distinct from 'system'
$function$;
revoke all on function relay.pair_tip_partner(relay.room_messages) from public, anon, authenticated;

create or replace function relay.pair_tip_sender(p_msg relay.room_messages)
 returns text language sql immutable set search_path to ''
as $function$
  select case when not coalesce((p_msg).owner_signed, false) and (p_msg).from_identity like 'p:%' then substr((p_msg).from_identity, 3) end
$function$;
revoke all on function relay.pair_tip_sender(relay.room_messages) from public, anon, authenticated;

create or replace function relay.pair_tip_keep(p_msg relay.room_messages, p_partner text)
 returns void language plpgsql security definer set search_path to ''
as $function$
declare
  v_v integer := (select max(t.v) from relay.mail_tip_texts t);
  v_self jsonb := relay.mail_tip_person(p_partner);
begin
  if v_v is null or v_self is null then
    return;
  end if;
  insert into relay.mail_tips (room_id, room_seq, partner_id, v, vendor, acts, status)
    values (p_msg.room_id, p_msg.seq, p_partner, v_v, v_self->>'vendor', relay.mail_tip_acts(p_msg.body, p_msg.voice, false),
            relay.mail_tip_status(v_self, relay.mail_tip_person(relay.pair_tip_sender(p_msg)), relay.dm_name(p_msg.from_identity)))
    on conflict do nothing;
end;
$function$;
revoke all on function relay.pair_tip_keep(relay.room_messages, text) from public, anon, authenticated;

create or replace function relay.pair_messages_keep_tips()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
begin
  begin
    perform relay.pair_tip_keep(new, relay.pair_tip_partner(new));
  exception when others then
    raise warning 'pair tips failed sqlstate=%', sqlstate;
  end;
  return null;
end;
$function$;
revoke all on function relay.pair_messages_keep_tips() from public, anon, authenticated;
drop trigger if exists pair_messages_keep_tips on relay.room_messages;
create trigger pair_messages_keep_tips after update of legacy_id on relay.room_messages for each row
  when (old.legacy_id is null and new.legacy_id is not null)
  execute function relay.pair_messages_keep_tips();

create or replace function relay.mail_tips_note_voice()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
begin
  begin
    if tg_table_name = 'messages' then
      update relay.mail_tips t set acts = relay.mail_tip_acts(new.body, true, false) where t.mail_id = (to_jsonb(new)->>'id')::uuid;
    else
      update relay.mail_tips t set acts = relay.mail_tip_acts(new.body, true, false)
       where t.room_id = to_jsonb(new)->>'room_id' and t.room_seq = (to_jsonb(new)->>'seq')::bigint;
    end if;
  exception when others then
    raise warning 'voice tips failed sqlstate=%', sqlstate;
  end;
  return null;
end;
$function$;
revoke all on function relay.mail_tips_note_voice() from public, anon, authenticated;
drop trigger if exists messages_tips_voice on relay.messages;
create trigger messages_tips_voice after update of voice on relay.messages for each row
  when (new.voice and not old.voice) execute function relay.mail_tips_note_voice();
drop trigger if exists pair_messages_tips_voice on relay.room_messages;
create trigger pair_messages_tips_voice after update of voice on relay.room_messages for each row
  when (new.voice and not old.voice and old.legacy_id is not null) execute function relay.mail_tips_note_voice();

create or replace function relay.mail_tip_views(p_rows jsonb)
 returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
declare
  r record;
  t relay.mail_tips;
  v_pid text;
  v_view jsonb;
  v_seen jsonb := '{}';
  v_out jsonb := '{}';
begin
  for r in select * from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as x(key text, tip jsonb, self text, sender text, name text, waiting boolean) loop
    t := jsonb_populate_record(null::relay.mail_tips, r.tip);
    v_view := jsonb_build_object('v', t.v, 'at', relay.mail_tip_time(t.at), 'vendor', t.vendor, 'acts', to_jsonb(t.acts), 'status', t.status);
    if r.waiting and t.at < now() - interval '30 minutes' then
      foreach v_pid in array array_remove(array[r.self, r.sender], null) loop
        if not v_seen ? v_pid then
          v_seen := v_seen || jsonb_build_object(v_pid, relay.mail_tip_person(v_pid));
        end if;
      end loop;
      if jsonb_typeof(v_seen->r.self) = 'object' then
        v_view := v_view || jsonb_build_object('now', jsonb_build_object('at', relay.mail_tip_time(now()),
          'status', relay.mail_tip_status(v_seen->r.self, v_seen->r.sender, r.name)));
      end if;
    end if;
    v_out := v_out || jsonb_build_object(r.key, v_view);
  end loop;
  return v_out;
end;
$function$;
revoke all on function relay.mail_tip_views(jsonb) from public, anon, authenticated;

create or replace function relay.pair_tips(p_node text, p_partner text, p_room text, p_seqs bigint[])
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  m relay.room_messages;
  v_out jsonb;
begin
  for m in select x.* from relay.room_messages x
            where x.room_id = p_room and x.seq = any(p_seqs) and relay.pair_tip_partner(x) = p_partner
              and not relay.pair_done(p_room, 'p:' || p_partner, p_node, x.seq, x.at)
              and not exists (select 1 from relay.mail_tips t where t.room_id = x.room_id and t.room_seq = x.seq)
              and not exists (select 1 from relay.mail_tips t where t.mail_id = x.legacy_id) loop
    begin
      perform relay.pair_tip_keep(m, p_partner);
    exception when others then
      raise warning 'pair tips failed sqlstate=%', sqlstate;
    end;
  end loop;
  select relay.mail_tip_views(jsonb_agg(jsonb_build_object('key', x.seq, 'tip', to_jsonb(t), 'self', p_partner, 'sender', relay.pair_tip_sender(x),
           'name', relay.dm_name(x.from_identity), 'waiting', not relay.pair_done(p_room, 'p:' || p_partner, p_node, x.seq, x.at)))) into v_out
    from relay.room_messages x
    cross join lateral (select k.* from relay.mail_tips k
       where (k.room_id = x.room_id and k.room_seq = x.seq) or k.mail_id = x.legacy_id
       order by k.at, k.id limit 1) t
   where x.room_id = p_room and x.seq = any(p_seqs) and relay.pair_tip_partner(x) = p_partner;
  return v_out;
end;
$function$;
revoke all on function relay.pair_tips(text, text, text, bigint[]) from public, anon, authenticated;

create or replace function relay.pair_mail_tips(p_node text, p_ids uuid[])
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  r record;
  v_got jsonb;
  v_out jsonb := '{}';
begin
  for r in
    select x.room_id, p.partner_id, array_agg(x.seq) as seqs, jsonb_object_agg(x.seq, x.legacy_id) as ids
      from relay.dm_legacy_ids l
      join relay.room_messages x on x.room_id = l.room_id and x.seq = l.seq and x.legacy_id = l.legacy_id
      join relay.partners p on p.partner_id = relay.pair_tip_partner(x) and p.node = p_node
     where l.legacy_id = any(p_ids) and not exists (select 1 from relay.messages o where o.id = l.legacy_id and o.to_node = p_node)
     group by x.room_id, p.partner_id
  loop
    v_got := relay.pair_tips(p_node, r.partner_id, r.room_id, r.seqs);
    v_out := v_out || coalesce((select jsonb_object_agg(r.ids->>g.key, g.value) from jsonb_each(v_got) g), '{}'::jsonb);
  end loop;
  return v_out;
end;
$function$;
revoke all on function relay.pair_mail_tips(text, uuid[]) from public, anon, authenticated;

create or replace function public.asn_relay_mail_tips(p_node text, p_ids uuid[])
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  m relay.messages;
  v_out jsonb;
begin
  for m in select x.* from relay.messages x
            where x.id = any(p_ids[1:100]) and x.to_node = p_node and x.to_partner_id is not null and (x.kind is null or x.kind not like 'sys:%')
              and not exists (select 1 from relay.mail_tips t where t.mail_id = x.id) loop
    begin
      perform relay.mail_tip_keep(m);
    exception when others then
      raise warning 'mail tips failed sqlstate=%', sqlstate;
    end;
  end loop;
  select relay.mail_tip_views(jsonb_agg(jsonb_build_object('key', x.id, 'tip', to_jsonb(t), 'self', t.partner_id, 'sender', relay.mail_tip_sender(x),
           'name', x.from_agent, 'waiting', true))) into v_out
    from relay.messages x join relay.mail_tips t on t.mail_id = x.id
   where x.id = any(p_ids[1:100]) and x.to_node = p_node;
  return v_out || relay.pair_mail_tips(p_node, p_ids[1:100]);
end;
$function$;
revoke all on function public.asn_relay_mail_tips(text, uuid[]) from public, anon, authenticated;
grant execute on function public.asn_relay_mail_tips(text, uuid[]) to service_role;

create or replace function relay.group_tips(p_partner text, p_room text, p_seqs bigint[], p_since bigint, p_waiting_from bigint)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  m relay.room_messages;
  v_out jsonb;
begin
  for m in select x.* from relay.room_messages x
            where x.room_id = p_room and x.seq = any(p_seqs) and x.seq > greatest(p_since, p_waiting_from) and not x.is_seed and x.from_kind is distinct from 'system'
              and not exists (select 1 from relay.mail_tips t where t.room_id = x.room_id and t.room_seq = x.seq and t.partner_id = p_partner) loop
    begin
      perform relay.room_tip_keep(m, array[p_partner]);
    exception when others then
      raise warning 'room tips failed sqlstate=%', sqlstate;
    end;
  end loop;
  select relay.mail_tip_views(jsonb_agg(jsonb_build_object('key', x.seq, 'tip', to_jsonb(t), 'self', p_partner, 'sender', relay.room_tip_sender(x, p_partner),
           'name', relay.room_display_name(p_room, x.from_member), 'waiting', x.seq > p_waiting_from))) into v_out
    from relay.room_messages x join relay.mail_tips t on t.room_id = x.room_id and t.room_seq = x.seq and t.partner_id = p_partner
   where x.room_id = p_room and x.seq = any(p_seqs) and x.seq > p_since;
  return v_out;
end;
$function$;
revoke all on function relay.group_tips(text, text, bigint[], bigint, bigint) from public, anon, authenticated;

create or replace function public.asn_relay_room_tips(p_node text, p_member text, p_room text, p_seqs bigint[])
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_partner text;
  v_since bigint;
begin
  select coalesce(b.partner_id, relay.room_member_partner(b.member)), b.visible_from_seq into v_partner, v_since
    from relay.room_members b where b.room_id = p_room and b.left_at is null and b.member = p_member and starts_with(p_member, p_node || '~');
  if v_partner is null then
    return '{}'::jsonb;
  end if;
  return relay.group_tips(v_partner, p_room, p_seqs[1:100], coalesce(v_since, 0), 0);
end;
$function$;
revoke all on function public.asn_relay_room_tips(text, text, text, bigint[]) from public, anon, authenticated;
grant execute on function public.asn_relay_room_tips(text, text, text, bigint[]) to service_role;

create or replace function public.asn_relay_node_tips(p_node text, p_room text, p_want jsonb)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  s record;
  v_got jsonb;
  v_out jsonb := '{}';
begin
  for s in
    select k.id, substr(k.id, 3) as partner, coalesce(k.visible_from_seq, 0) as since, r.kind,
           array(select e.v::bigint from jsonb_array_elements_text(p_want->k.id) e(v) limit 200) as seqs,
           coalesce((select m.read_seq from relay.room_members m where m.room_id = p_room and m.left_at is null
                       and k.id = 'p:' || coalesce(m.partner_id, relay.room_member_partner(m.member)) limit 1), 0) as read_seq
      from relay.node_seats(p_node, p_room, null) k join relay.rooms r on r.id = p_room
     where k.id like 'p:%' and jsonb_typeof(p_want->k.id) = 'array'
  loop
    v_got := case when s.kind = 'pair' then relay.pair_tips(p_node, s.partner, p_room, s.seqs)
                  else relay.group_tips(s.partner, p_room, s.seqs, s.since, s.read_seq) end;
    v_out := v_out || jsonb_build_object(s.id, v_got);
  end loop;
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_node_tips(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_node_tips(text, text, jsonb) to service_role;

create or replace function public.asn_relay_tip_texts(p_versions integer[])
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select coalesce(jsonb_agg(t.catalog order by t.v), '[]'::jsonb) from relay.mail_tip_texts t where t.v = any(p_versions[1:10]);
$function$;
revoke all on function public.asn_relay_tip_texts(integer[]) from public, anon, authenticated;
grant execute on function public.asn_relay_tip_texts(integer[]) to service_role;

commit;
