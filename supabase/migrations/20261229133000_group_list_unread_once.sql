begin;

set local lock_timeout = '5s';

do $patch$
declare
  v_def text := replace(pg_catalog.pg_get_functiondef('public.asn_relay_group_list(text, boolean, uuid)'::regprocedure), E'\r', '');
  v_was text;
  v_now text;
  v_step integer := 0;
begin
  if position('fresh as materialized (' in v_def) > 0 then
    return;
  end if;
  for v_was, v_now in values
    ($t$    'mine', (select coalesce(jsonb_agg(jsonb_build_object(
$t$, $t$    'mine', (with me as materialized (
        select rm.*, greatest(rm.read_seq, rm.visible_from_seq) as seen_seq from relay.room_members rm
         where rm.room_id = r.id and rm.left_at is null
           and relay.room_member_is_mine(rm.member, p_node, p_owner, v_u, r.tenant_id, v_t)
      ), cut as materialized (
        select array_agg(distinct me.seen_seq order by me.seen_seq) as seqs, min(me.seen_seq) as lowest from me
      ), fresh as materialized (
        select width_bucket(m.seq - 1, cut.seqs) as step, m.from_member, count(*) as n
          from cut join relay.room_messages m on m.room_id = r.id and m.seq > cut.lowest
         where not m.is_seed and m.from_kind is distinct from 'system'
         group by 1, 2
      ) select coalesce(jsonb_agg(jsonb_build_object(
$t$),
    ($t$        'unread', (select count(*) from relay.room_messages m
                   where m.room_id = r.id and m.seq > greatest(rm.read_seq, rm.visible_from_seq) and m.from_member <> rm.member
                     and not m.is_seed and m.from_kind is distinct from 'system')
$t$, $t$        'unread', (select coalesce(sum(f.n), 0)::bigint from fresh f, cut
                   where f.step >= width_bucket(rm.seen_seq, cut.seqs) and f.from_member <> rm.member)
$t$),
    ($t$      from relay.room_members rm
      where rm.room_id = r.id and rm.left_at is null
        and relay.room_member_is_mine(rm.member, p_node, p_owner, v_u, r.tenant_id, v_t)),
$t$, $t$      from me rm),
$t$)
  loop
    v_step := v_step + 1;
    v_was := replace(v_was, E'\r', '');
    v_now := replace(v_now, E'\r', '');
    if (char_length(v_def) - char_length(replace(v_def, v_was, ''))) <> char_length(v_was) then
      raise exception '群組列表的內容和預期不同，未讀數的第 % 處接不上去', v_step;
    end if;
    v_def := replace(v_def, v_was, v_now);
  end loop;
  execute v_def;
end
$patch$;

commit;
