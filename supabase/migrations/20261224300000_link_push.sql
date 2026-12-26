begin;

create table if not exists relay.link_seq (
  node text not null,
  seq bigint not null,
  constraint link_seq_pkey primary key (node),
  constraint link_seq_node_fkey foreign key (node) references relay.nodes(id) on delete cascade
);
alter table relay.link_seq enable row level security;
revoke all on relay.link_seq from public, anon, authenticated;

create table if not exists relay.link_log (
  node text not null,
  seq bigint not null,
  mail_id uuid,
  room_id text,
  room_seq bigint,
  at timestamptz not null default now(),
  constraint link_log_pkey primary key (node, seq),
  constraint link_log_ref_check check ((mail_id is not null and room_id is null and room_seq is null) or (mail_id is null and room_id is not null and room_seq is not null)),
  constraint link_log_node_fkey foreign key (node) references relay.nodes(id) on delete cascade
);
create unique index if not exists link_log_mail_key on relay.link_log (node, mail_id) where mail_id is not null;
create unique index if not exists link_log_room_key on relay.link_log (node, room_id, room_seq) where room_id is not null;
alter table relay.link_log enable row level security;
revoke all on relay.link_log from public, anon, authenticated;

create or replace function relay.link_mail_view(p_id uuid)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object(
      'id', m.id, 'from_node', relay.person_view_node(m.tenant_id, m.from_node, m.from_agent, m.person_user), 'from_agent', m.from_agent,
      'to_node', m.to_node, 'to_agent', m.to_agent, 'body', m.body,
      'to_partner_id', m.to_partner_id, 'from_partner_id', m.from_partner_id, 'about_partner_id', m.about_partner_id,
      'reply_to', m.reply_to, 'created_at', m.created_at, 'expects_reply', m.expects_reply,
      'fanout_id', m.fanout_id, 'voice', m.voice,
      'kind', m.kind, 'from_owner', coalesce(f.owner_user is not null and f.owner_user = t.owner_user, false),
      'sender_display', case when m.owner_signed or m.person_user is not null then nullif(btrim(t.owner_name), '') end,
      'sender_device', f.name,
      'sender_engine', case when f.kind = 'cloud' then 'cloud'
         else (select r.engine from relay.roster r where r.node = m.from_node and r.name = m.from_agent) end,
      'trust', case when m.owner_signed then 'owner' else 'member' end)
  from relay.messages m
  join relay.nodes f on f.id = m.from_node
  left join relay.tenants t on t.id = m.tenant_id
  where m.id = p_id;
$function$;
revoke all on function relay.link_mail_view(uuid) from public, anon, authenticated;

create or replace function public.asn_relay_link_take(p_topics text[], p_mail uuid default null, p_room text default null, p_room_seq bigint default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_n relay.nodes%rowtype;
  v_user uuid;
  v_seq bigint;
  v_items jsonb;
  v_out jsonb := '[]'::jsonb;
  v_notices boolean := p_mail is null and p_room is null;
  r record;
begin
  for v_n in
    select n.* from relay.nodes n join relay.tenants t on t.id = n.tenant_id
     where n.bell_topic = any(p_topics) and n.status = 'active' and t.features->'link_push' = 'true'::jsonb
       and (p_room is null or n.kind = 'web')
     order by n.id
  loop
    if v_n.kind = 'web' and not exists (select 1 from relay.web_sessions s where s.node_id = v_n.id and public.asn_relay_web_session_valid(s.session_id)) then
      continue;
    end if;
    v_user := case when v_n.kind = 'web' then v_n.owner_user end;
    v_items := '[]'::jsonb;
    insert into relay.link_seq (node, seq) values (v_n.id, floor(extract(epoch from now()))::bigint) on conflict (node) do nothing;
    select s.seq into v_seq from relay.link_seq s where s.node = v_n.id for update;
    for r in
      select x.* from (
        select m.id as mail_id, null::text as room_id, null::bigint as room_seq, m.created_at as at
          from relay.messages m
         where p_room is null and m.to_node = v_n.id and m.acked_at is null and (m.kind is null or m.kind not like 'sys:%')
           and (m.id = p_mail or m.fanout_id = p_mail or (v_notices and m.kind is not null and m.created_at > now() - interval '10 minutes'))
           and not exists (select 1 from relay.link_log l where l.node = v_n.id and l.mail_id = m.id)
        union all
        select null, g.room_id, g.seq, g.at
          from relay.room_members mb
          join relay.rooms rr on rr.id = mb.room_id
          join relay.room_messages g on g.room_id = mb.room_id and g.seq > mb.visible_from_seq
           and g.seq >= case when v_notices then rr.last_seq - 19 else p_room_seq end
         where p_mail is null and v_user is not null and mb.member = '~u:' || v_user::text and relay.room_is_member(mb.room_id, mb.member)
           and case when v_notices then g.from_kind = 'system' and g.at > now() - interval '10 minutes'
                    else mb.room_id = p_room and g.seq = p_room_seq end
           and not exists (select 1 from relay.link_log l where l.node = v_n.id and l.room_id = g.room_id and l.room_seq = g.seq)
      ) x
      order by x.at, x.mail_id, x.room_id, x.room_seq
      limit 50
    loop
      v_seq := v_seq + 1;
      insert into relay.link_log (node, seq, mail_id, room_id, room_seq) values (v_n.id, v_seq, r.mail_id, r.room_id, r.room_seq);
      v_items := v_items || jsonb_build_array(jsonb_build_object('seq', v_seq)
        || case when r.mail_id is not null then jsonb_build_object('mail', relay.link_mail_view(r.mail_id))
                else jsonb_build_object('room', r.room_id, 'room_seq', r.room_seq) end);
    end loop;
    if jsonb_array_length(v_items) > 0 then
      update relay.link_seq set seq = v_seq where node = v_n.id;
      delete from relay.link_log where node = v_n.id and at < now() - interval '3 days';
      v_out := v_out || jsonb_build_array(jsonb_build_object('node', v_n.id, 'tenant', v_n.tenant_id, 'user', v_user, 'items', v_items));
    end if;
  end loop;
  return v_out;
end;
$function$;
revoke all on function public.asn_relay_link_take(text[], uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.asn_relay_link_take(text[], uuid, text, bigint) to service_role;

commit;
