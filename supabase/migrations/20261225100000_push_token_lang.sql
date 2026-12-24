begin;

set local lock_timeout = '5s';

alter table relay.push_tokens add column if not exists lang text not null default 'zh-Hant';
alter table relay.push_tokens drop constraint if exists push_tokens_lang_check;
alter table relay.push_tokens add constraint push_tokens_lang_check check (lang in ('zh-Hant', 'en'));

drop function if exists public.asn_relay_push_register(text, text);

create or replace function public.asn_relay_push_register(p_node text, p_token text, p_lang text default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
begin
  if p_token is null or char_length(p_token) not between 32 and 1024 or p_token !~ '^[A-Za-z0-9_:-]+$'
     or p_lang not in ('zh-Hant', 'en') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if not exists (select 1 from relay.nodes where id = p_node and status = 'active' and platform = 'android') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  delete from relay.push_tokens where token = p_token and node <> p_node;
  insert into relay.push_tokens (node, token, lang) values (p_node, p_token, coalesce(p_lang, 'zh-Hant'))
    on conflict (node) do update set token = excluded.token, updated_at = now(), lang = coalesce(p_lang, push_tokens.lang);
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.asn_relay_push_register(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_push_register(text, text, text) to service_role;

create or replace function public.asn_relay_push_targets(p_user uuid, p_kind text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_out jsonb;
begin
  if p_kind is null or p_kind not in ('owner_mail', 'waiting', 'confirm') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p_user is null then
    return jsonb_build_object('targets', '[]'::jsonb);
  end if;
  if p_kind = 'confirm' then
    select coalesce(jsonb_agg(jsonb_build_object('node', t.node, 'token', t.token, 'lang', t.lang) order by t.node), '[]'::jsonb) into v_out
      from relay.push_tokens t join relay.nodes n on n.id = t.node
     where n.owner_user = p_user and n.status = 'active' and n.platform = 'android'
       and t.updated_at > now() - interval '30 days'
       and not exists (select 1 from relay.asn_presence p where p.node = t.node and p.fg_at > now() - interval '3 minutes');
    return jsonb_build_object('targets', v_out);
  end if;
  with due as (
    select t.node
      from relay.push_tokens t join relay.nodes n on n.id = t.node
     where n.owner_user = p_user and n.status = 'active' and n.platform = 'android'
       and t.updated_at > now() - interval '30 days'
       and not exists (select 1 from relay.asn_presence p where p.node = t.node and p.fg_at > now() - interval '3 minutes')
  ), sent as (
    update relay.push_tokens t set last_sent_at = now()
      from due
     where t.node = due.node and (t.last_sent_at is null or t.last_sent_at < now() - interval '60 seconds')
    returning t.node, t.token, t.lang
  )
  select coalesce(jsonb_agg(jsonb_build_object('node', node, 'token', token, 'lang', lang) order by node), '[]'::jsonb) into v_out from sent;
  return jsonb_build_object('targets', v_out);
end;
$function$;

revoke all on function public.asn_relay_push_targets(uuid, text) from public, anon, authenticated;
grant execute on function public.asn_relay_push_targets(uuid, text) to service_role;

commit;
