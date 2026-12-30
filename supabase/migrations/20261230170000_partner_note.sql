begin;

set local lock_timeout = '5s';

alter table relay.partners add column if not exists note text;
alter table relay.partners add column if not exists note_at timestamptz;
alter table relay.partners drop constraint if exists partners_note_check;
alter table relay.partners add constraint partners_note_check check (note is null or char_length(note) <= 500);

create or replace function public.asn_relay_partner_note_set(p_node text, p_partner_id text, p_text text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_text text := nullif(btrim(coalesce(p_text, ''), E' \n'), '');
  v_at timestamptz;
begin
  if p_node is null or p_node = '' or p_partner_id is null or p_partner_id !~ '^p_[0-9a-f]{20}$' or char_length(v_text) > 500 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  update relay.partners p
     set note = v_text, note_at = case when v_text is not distinct from p.note then p.note_at when v_text is not null then now() end
    from relay.nodes n
   where p.partner_id = p_partner_id and p.node = p_node and n.id = p.node and n.status = 'active'
     and relay.partner_name_on(p_node, p.partner_id) is not null
  returning p.note_at into v_at;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  return jsonb_build_object('partner_id', p_partner_id, 'note_at', v_at);
end;
$function$;

create or replace function public.asn_relay_partner_note(p_node text, p_partner_id text)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select coalesce((
    select jsonb_build_object('partner_id', p.partner_id, 'note', p.note, 'note_at', p.note_at)
      from relay.nodes me
      join relay.nodes n on n.tenant_id = me.tenant_id
      join relay.partners p on p.node = n.id
     where me.id = p_node and me.status = 'active' and p.partner_id = p_partner_id), jsonb_build_object('error', 'not_found'));
$function$;

create or replace function relay.partner_note_of(p_partner text)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object('text', p.note, 'at', relay.mail_tip_time(p.note_at)) from relay.partners p where p.partner_id = p_partner and p.note is not null;
$function$;

revoke all on function public.asn_relay_partner_note_set(text, text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_note_set(text, text, text) to service_role;
revoke all on function public.asn_relay_partner_note(text, text) from public, anon, authenticated;
grant execute on function public.asn_relay_partner_note(text, text) to service_role;
revoke all on function relay.partner_note_of(text) from public, anon, authenticated;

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
  for r in select * from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as x(key text, tip jsonb, self text, sender text, name text, waiting boolean, login jsonb, note jsonb) loop
    t := jsonb_populate_record(null::relay.mail_tips, r.tip);
    v_view := jsonb_build_object('v', t.v, 'at', relay.mail_tip_time(t.at), 'vendor', t.vendor, 'acts', to_jsonb(t.acts), 'status', t.status)
      || jsonb_strip_nulls(jsonb_build_object('login', r.login, 'note', r.note));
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
           'name', x.from_agent, 'waiting', true,
           'login', relay.mail_login(t.partner_id, coalesce(x.person_user, relay.node_login(x.from_node)), true),
           'note', relay.partner_note_of(t.partner_id)))) into v_out
    from relay.messages x join relay.mail_tips t on t.mail_id = x.id
   where x.id = any(p_ids[1:100]) and x.to_node = p_node;
  return v_out || relay.pair_mail_tips(p_node, p_ids[1:100]);
end;
$function$;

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
           'name', relay.dm_name(x.from_identity), 'waiting', not relay.pair_done(p_room, 'p:' || p_partner, p_node, x.seq, x.at),
           'login', relay.mail_login(p_partner, relay.pair_login(x), true),
           'note', relay.partner_note_of(p_partner)))) into v_out
    from relay.room_messages x
    cross join lateral (select k.* from relay.mail_tips k
       where (k.room_id = x.room_id and k.room_seq = x.seq) or k.mail_id = x.legacy_id
       order by k.at, k.id limit 1) t
   where x.room_id = p_room and x.seq = any(p_seqs) and relay.pair_tip_partner(x) = p_partner;
  return v_out;
end;
$function$;

revoke all on function relay.mail_tip_views(jsonb) from public, anon, authenticated;
revoke all on function public.asn_relay_mail_tips(text, uuid[]) from public, anon, authenticated;
grant execute on function public.asn_relay_mail_tips(text, uuid[]) to service_role;
revoke all on function relay.pair_tips(text, text, text, bigint[]) from public, anon, authenticated;

commit;
