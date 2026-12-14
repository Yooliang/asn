begin;

create table if not exists relay.site_record_keys (
  key_hash text not null,
  tenant_id uuid not null,
  note text,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint site_record_keys_pkey primary key (key_hash),
  constraint site_record_keys_tenant_fkey foreign key (tenant_id) references relay.site_writers (tenant_id) on delete cascade,
  constraint site_record_keys_hash_check check (key_hash ~ '^[0-9a-f]{64}$'),
  constraint site_record_keys_note_check check (note is null or char_length(note) <= 200)
);
comment on table relay.site_record_keys is '只能寫官網版本紀錄的後台金鑰（只存 SHA-256 雜湊）；revoked_at 有值就失效。由負責人手動維護。';
alter table relay.site_record_keys enable row level security;
revoke all on relay.site_record_keys from public, anon, authenticated;

create or replace function relay.site_write_full(p_tenant uuid)
 returns boolean
 language sql
 stable
 set search_path to ''
as $function$
  select count(*) >= 120 from relay.site_write_log l where l.tenant_id = p_tenant and l.at > now() - interval '1 hour'
$function$;

create or replace function relay.site_writer_tenant(p_node text, out p_tenant uuid, out p_err text)
 language plpgsql
 stable
 set search_path to ''
as $function$
begin
  select n.tenant_id into p_tenant
  from relay.nodes n
  join relay.tenants t on t.id = n.tenant_id and t.status = 'active'
  join relay.site_writers w on w.tenant_id = n.tenant_id
  where n.id = p_node and n.status = 'active'
    and n.owner_user is not null and n.owner_user = t.owner_user;
  if p_tenant is null then
    p_err := 'not_allowed';
    return;
  end if;
  if relay.site_write_full(p_tenant) then
    p_tenant := null;
    p_err := 'rate_limited';
  end if;
end;
$function$;

create or replace function relay.site_platforms_union(p_old text[], p_new text[])
 returns text[]
 language sql
 immutable
 set search_path to ''
as $function$
  select coalesce(array_agg(t.name order by coalesce(array_position(array['官網', 'Linux', 'Play'], t.name), 4), t.first_at), '{}')
  from (
    select u.name, min(u.at) as first_at
    from unnest(coalesce(p_old, '{}') || coalesce(p_new, '{}')) with ordinality as u(name, at)
    group by u.name
  ) t
$function$;

create or replace function relay.site_release_write(p_tenant uuid, p_actor text, p_release jsonb, p_merge_platforms boolean)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
  v_version text;
  v_exists boolean;
  v_on date;
  v_items text[];
  v_platforms text[];
  v_commit text;
  v_notes text;
  v_chk text;
begin
  if p_release is null or jsonb_typeof(p_release) <> 'object' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  v_version := p_release->>'version';
  if coalesce(jsonb_typeof(p_release->'version'), '') <> 'string' or v_version !~ '^\d{1,4}\.\d{1,4}\.\d{1,4}$' then
    return jsonb_build_object('error', 'bad_request', 'field', 'version');
  end if;
  if p_merge_platforms then
    perform pg_advisory_xact_lock(hashtextextended('asn_site_release:' || v_version, 0));
  end if;
  v_exists := exists (select 1 from public.asn_site_releases r where r.version = v_version);

  if p_release ? 'released_on' then
    if coalesce(jsonb_typeof(p_release->'released_on'), '') <> 'string' or (p_release->>'released_on') !~ '^\d{4}-\d{2}-\d{2}$' then
      return jsonb_build_object('error', 'bad_request', 'field', 'released_on');
    end if;
    begin
      v_on := (p_release->>'released_on')::date;
    exception when others then
      return jsonb_build_object('error', 'bad_request', 'field', 'released_on');
    end;
    if v_on < date '2026-01-01' or v_on > current_date + 7 then
      return jsonb_build_object('error', 'bad_request', 'field', 'released_on');
    end if;
  end if;
  if p_release ? 'items' then
    v_items := relay.site_text_array(p_release->'items', 1, 30, 1000);
    if v_items is null then return jsonb_build_object('error', 'bad_request', 'field', 'items'); end if;
    if v_items = array['__unsafe__'] then return jsonb_build_object('error', 'unsafe_content', 'field', 'items'); end if;
  end if;
  if p_release ? 'platforms' and jsonb_typeof(p_release->'platforms') <> 'null' then
    v_platforms := relay.site_text_array(p_release->'platforms', 0, 10, 20);
    if v_platforms is null then return jsonb_build_object('error', 'bad_request', 'field', 'platforms'); end if;
    if v_platforms = array['__unsafe__'] then return jsonb_build_object('error', 'unsafe_content', 'field', 'platforms'); end if;
  end if;
  if p_merge_platforms and p_release ? 'platforms' then
    v_platforms := relay.site_platforms_union(
      (select r.platforms from public.asn_site_releases r where r.version = v_version for update), v_platforms);
    if cardinality(v_platforms) > 10 then return jsonb_build_object('error', 'bad_request', 'field', 'platforms'); end if;
  end if;
  if p_release ? 'commit_sha' and coalesce(p_release->>'commit_sha', '') <> '' then
    v_commit := p_release->>'commit_sha';
    if jsonb_typeof(p_release->'commit_sha') <> 'string' or v_commit !~ '^[0-9a-f]{7,40}$' then
      return jsonb_build_object('error', 'bad_request', 'field', 'commit_sha');
    end if;
  end if;
  if p_release ? 'notes' and coalesce(p_release->>'notes', '') <> '' then
    v_notes := p_release->>'notes';
    if jsonb_typeof(p_release->'notes') <> 'string' then return jsonb_build_object('error', 'bad_request', 'field', 'notes'); end if;
    v_chk := relay.site_text_ok(v_notes, 2000);
    if v_chk = 'unsafe' then return jsonb_build_object('error', 'unsafe_content', 'field', 'notes'); end if;
    if v_chk <> 'ok' then return jsonb_build_object('error', 'bad_request', 'field', 'notes'); end if;
  end if;

  if not v_exists then
    if v_on is null or v_items is null then
      return jsonb_build_object('error', 'missing_fields', 'field', case when v_on is null then 'released_on' else 'items' end);
    end if;
    insert into public.asn_site_releases (version, released_on, items, platforms, commit_sha, notes)
    values (v_version, v_on, v_items, coalesce(v_platforms, '{}'), v_commit, v_notes);
  else
    update public.asn_site_releases r set
      released_on = case when p_release ? 'released_on' then v_on else r.released_on end,
      items = case when p_release ? 'items' then v_items else r.items end,
      platforms = case when p_release ? 'platforms' then coalesce(v_platforms, '{}') else r.platforms end,
      commit_sha = case when p_release ? 'commit_sha' then v_commit else r.commit_sha end,
      notes = case when p_release ? 'notes' then v_notes else r.notes end,
      updated_at = now()
    where r.version = v_version;
  end if;
  insert into relay.site_write_log (node, tenant_id, action, target) values (p_actor, p_tenant, 'release', v_version);
  return jsonb_build_object('ok', true, 'version', v_version, 'created', not v_exists);
end;
$function$;

create or replace function public.asn_relay_site_release_upsert(p_node text, p_release jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_tenant uuid;
  v_err text;
begin
  select w.p_tenant, w.p_err into v_tenant, v_err from relay.site_writer_tenant(p_node) w;
  if v_tenant is null then
    return jsonb_build_object('error', v_err);
  end if;
  return relay.site_release_write(v_tenant, p_node, p_release, false);
end;
$function$;

create or replace function public.asn_relay_site_record_write(p_key_hash text, p_release jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_tenant uuid;
begin
  select k.tenant_id into v_tenant
  from relay.site_record_keys k
  join relay.tenants t on t.id = k.tenant_id and t.status = 'active'
  where k.key_hash = p_key_hash and k.revoked_at is null;
  if v_tenant is null then
    return jsonb_build_object('error', 'unauthorized');
  end if;
  if relay.site_write_full(v_tenant) then
    return jsonb_build_object('error', 'rate_limited');
  end if;
  return relay.site_release_write(v_tenant, 'site-record', p_release, true);
end;
$function$;

revoke all on function relay.site_write_full(uuid) from public, anon, authenticated;
revoke all on function relay.site_writer_tenant(text) from public, anon, authenticated;
revoke all on function relay.site_platforms_union(text[], text[]) from public, anon, authenticated;
revoke all on function relay.site_release_write(uuid, text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.asn_relay_site_release_upsert(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_site_release_upsert(text, jsonb) to service_role;
revoke all on function public.asn_relay_site_record_write(text, jsonb) from public, anon, authenticated;
grant execute on function public.asn_relay_site_record_write(text, jsonb) to service_role;

commit;
