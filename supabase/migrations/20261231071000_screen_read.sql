begin;

set local lock_timeout = '5s';

create table if not exists relay.screen_reads (
  id uuid primary key default gen_random_uuid(),
  node text not null references relay.nodes(id) on delete cascade,
  reader text not null references relay.nodes(id) on delete cascade,
  owner_user uuid not null,
  hash text not null check (hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'waiting' check (status in ('waiting', 'taken', 'ready', 'failed')),
  screen jsonb check (screen is null or (jsonb_typeof(screen) = 'object' and octet_length(screen::text) <= 32000)),
  reading jsonb check (reading is null or (jsonb_typeof(reading) = 'object' and octet_length(reading::text) <= 8000)),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '1 minute',
  constraint screen_reads_kept check ((screen is not null) = (status in ('waiting', 'taken')) and (reading is not null) = (status = 'ready')),
  constraint screen_reads_two check (node <> reader)
);
create index if not exists screen_reads_node_idx on relay.screen_reads (node, created_at);
create index if not exists screen_reads_reader_idx on relay.screen_reads (reader, status);
alter table relay.screen_reads enable row level security;
revoke all on relay.screen_reads from public, anon, authenticated;

create table if not exists relay.screen_read_counts (
  node text not null references relay.nodes(id) on delete cascade,
  hour timestamptz not null,
  n integer not null default 0,
  primary key (node, hour)
);
alter table relay.screen_read_counts enable row level security;
revoke all on relay.screen_read_counts from public, anon, authenticated;

do $patch$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_set_node_caps(text, jsonb)'::regprocedure), E'\r', '');
  v_was constant text := '''dm_sync'')';
  v_now constant text := '''dm_sync'', ''screen_read'')';
begin
  if position('''screen_read''' in v_def) > 0 then
    return;
  end if;
  if (char_length(v_def) - char_length(replace(v_def, v_was, ''))) <> char_length(v_was) then
    raise exception '節點能力的內容和預期不同，screen_read 加不進去';
  end if;
  execute replace(v_def, v_was, v_now);
end
$patch$;

create or replace function relay.screen_reader_for(p_node text)
 returns text language sql stable security definer set search_path to ''
as $function$
  select n.id
    from relay.nodes me
    join relay.nodes n on n.owner_user = me.owner_user and n.tenant_id = me.tenant_id and n.id <> me.id
   where me.id = p_node and me.status = 'active' and me.owner_user is not null
     and coalesce(n.kind, '') not in ('web', 'cloud')
     and relay.node_cap_fresh(n.id, 'screen_read')
     and not exists (select 1 from relay.screen_reads r where r.reader = n.id and r.status in ('waiting', 'taken') and r.expires_at > now())
   order by n.last_active_at desc nulls last, n.id
   limit 1;
$function$;

create or replace function relay.screen_reads_sweep()
 returns void language sql security definer set search_path to ''
as $function$
  delete from relay.screen_reads where expires_at <= now();
$function$;

create or replace function relay.screen_read_owned(p_node text, p_owner uuid)
 returns boolean language sql stable security definer set search_path to ''
as $function$
  select exists (select 1 from relay.nodes n where n.id = p_node and n.status = 'active' and n.owner_user = p_owner);
$function$;

create or replace function public.asn_relay_screen_read_ask(p_node text, p_hash text, p_screen jsonb)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  c_per_hour constant int := 30;
  v_reader text;
  v_id uuid;
  v_n int;
begin
  if p_node is null or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' or p_screen is null or jsonb_typeof(p_screen) <> 'object' or octet_length(p_screen::text) > 32000 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  delete from relay.screen_read_counts where hour < now() - interval '1 day';
  v_reader := relay.screen_reader_for(p_node);
  if v_reader is null then
    return jsonb_build_object('ok', true, 'nobody', true);
  end if;
  insert into relay.screen_read_counts as c (node, hour, n) values (p_node, date_trunc('hour', now()), 1)
    on conflict (node, hour) do update set n = c.n + 1 returning n into v_n;
  if v_n > c_per_hour then
    return jsonb_build_object('ok', true, 'nobody', true);
  end if;
  insert into relay.screen_reads (node, reader, owner_user, hash, screen)
    select p_node, v_reader, n.owner_user, p_hash, p_screen from relay.nodes n where n.id = p_node returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'bell_topic', (select bell_topic from relay.nodes where id = v_reader));
end;
$function$;

create or replace function public.asn_relay_screen_read_take(p_node text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare v_out jsonb;
begin
  with mine as (
    update relay.screen_reads r set status = 'taken'
      where r.reader = p_node and r.status = 'waiting' and r.expires_at > now()
        and relay.screen_read_owned(p_node, r.owner_user)
      returning r.id, r.screen, r.created_at)
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'screen', screen) order by created_at), '[]'::jsonb) into v_out from mine;
  return jsonb_build_object('ok', true, 'asks', v_out);
end;
$function$;

create or replace function public.asn_relay_screen_read_answer(p_node text, p_id uuid, p_reading jsonb)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare v_asker text;
begin
  if p_node is null or p_id is null or (p_reading is not null and (jsonb_typeof(p_reading) <> 'object' or octet_length(p_reading::text) > 8000)) then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.screen_reads
     set status = case when p_reading is null then 'failed' else 'ready' end, reading = p_reading, screen = null
   where id = p_id and reader = p_node and status = 'taken' and expires_at > now() and relay.screen_read_owned(p_node, owner_user)
   returning node into v_asker;
  if v_asker is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'bell_topic', (select bell_topic from relay.nodes where id = v_asker));
end;
$function$;

create or replace function public.asn_relay_screen_read_get(p_node text, p_id uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare v_r relay.screen_reads%rowtype;
begin
  delete from relay.screen_reads where id = p_id and node = p_node and relay.screen_read_owned(p_node, owner_user) and (status in ('ready', 'failed') or expires_at <= now()) returning * into v_r;
  if v_r.id is not null then
    return jsonb_build_object('ok', true, 'status', case when v_r.status = 'ready' then 'ready' else 'failed' end)
      || case when v_r.status = 'ready' then jsonb_build_object('hash', v_r.hash, 'reading', v_r.reading) else '{}'::jsonb end;
  end if;
  if exists (select 1 from relay.screen_reads where id = p_id and node = p_node and relay.screen_read_owned(p_node, owner_user)) then
    return jsonb_build_object('ok', true, 'status', 'waiting');
  end if;
  return jsonb_build_object('error', 'not_found');
end;
$function$;

revoke all on function relay.screen_reader_for(text) from public, anon, authenticated;
revoke all on function relay.screen_reads_sweep() from public, anon, authenticated;
revoke all on function relay.screen_read_owned(text, uuid) from public, anon, authenticated;
revoke all on function public.asn_relay_screen_read_ask(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.asn_relay_screen_read_take(text) from public, anon, authenticated;
revoke all on function public.asn_relay_screen_read_answer(text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.asn_relay_screen_read_get(text, uuid) from public, anon, authenticated;
grant execute on function public.asn_relay_screen_read_ask(text, text, jsonb) to service_role;
grant execute on function public.asn_relay_screen_read_take(text) to service_role;
grant execute on function public.asn_relay_screen_read_answer(text, uuid, jsonb) to service_role;
grant execute on function public.asn_relay_screen_read_get(text, uuid) to service_role;

select cron.unschedule('asn-screen-read-sweep') where exists (select 1 from cron.job where jobname = 'asn-screen-read-sweep');
select cron.schedule('asn-screen-read-sweep', '* * * * *', $$ select relay.screen_reads_sweep(); $$);

commit;
