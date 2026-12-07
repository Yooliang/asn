-- 夥伴編號改由後台發（#2903 第 1 張，純新增）：電腦端認不出「這個視窗是哪一位」時，向後台要一個新編號。
-- 要號時附 claim_key（電腦端自己產、先寫進存檔再送的一次性隨機鍵）：同一把鍵重送、回應遺失再送，回的永遠是同一個編號，不會發兩個。
-- 本張只新增一張表與一支函式，沒有人呼叫它（電腦端第 2 張才接）；不動 asn_relay_partner_sync、不動任何既有資料。
-- 發出來的夥伴先沒有名字、沒有對話編號（current_name 為空）：名單與離線列都只列有名字的夥伴，所以電腦端第一次用這個編號上報視窗之前，清單上看不到它；
-- 上報時走 partner_sync 的「帶編號且這台已有」那一條，補上名字與對話編號。編號格式與電腦發的相同（p_ 加 20 個小寫十六進位字元）。
begin;

create table relay.partner_claims (
  node text not null,
  claim_key text not null,
  partner_id text not null,
  created_at timestamptz not null default now(),
  constraint partner_claims_pkey primary key (node, claim_key),
  constraint partner_claims_node_fkey foreign key (node) references relay.nodes(id),
  constraint partner_claims_key_check check (claim_key ~ '^[0-9a-f]{32}$'),
  constraint partner_claims_partner_uidx unique (partner_id)
);
create index partner_claims_created_idx on relay.partner_claims (created_at);
alter table relay.partner_claims enable row level security;
revoke all on relay.partner_claims from public, anon, authenticated;

-- 回 {ok, partner_id, existing}：existing＝這把鍵以前就換過編號（重送）。節點取自金鑰；鍵不合格式回 bad_request。
create or replace function public.asn_relay_partner_claim(p_node text, p_claim_key text, p_engine text default null, p_model text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_tenant uuid;
  v_pid text;
begin
  if p_claim_key is null or p_claim_key !~ '^[0-9a-f]{32}$' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_engine is not null and p_engine !~ '^[a-z][a-z0-9_-]{0,19}$' then p_engine := null; end if;
  if p_model is not null and char_length(p_model) > 60 then p_model := null; end if;
  select tenant_id into v_tenant from relay.nodes where id = p_node;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  -- 同一節點同一把鍵的要號串起來：同時兩個請求也只會建一個
  perform pg_advisory_xact_lock(hashtext('partner_claim:' || p_node || ':' || p_claim_key));
  select partner_id into v_pid from relay.partner_claims where node = p_node and claim_key = p_claim_key;
  if v_pid is not null then
    return jsonb_build_object('ok', true, 'partner_id', v_pid, 'existing', true);
  end if;
  -- 發號：UUID 去連字號取前 20 個字元（與其他後台發號處相同），撞號就重抽
  loop
    v_pid := 'p_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);
    exit when not exists (select 1 from relay.partners where partner_id = v_pid);
  end loop;
  insert into relay.partners (partner_id, tenant_id, node, engine, model) values (v_pid, v_tenant, p_node, p_engine, p_model);
  insert into relay.partner_claims (node, claim_key, partner_id) values (p_node, p_claim_key, v_pid);
  return jsonb_build_object('ok', true, 'partner_id', v_pid, 'existing', false);
end;
$function$;
revoke all on function public.asn_relay_partner_claim(text, text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_claim(text, text, text, text) to service_role;

commit;
