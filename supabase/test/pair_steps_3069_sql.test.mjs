import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { readMigration, runnable } from '../tools/schema-lib.mjs'
import { compatWorlds } from './_dm_world.mjs'
import { one, all, U1, T1, PHN, PC, W1, W2, P1 } from './_dm_fixture.mjs'

closeAtEnd()
const STEPS = '20261227501600_pair_steps.sql'
const up = readMigration(STEPS), down = readMigration('../rollback/20261227501600_pair_steps_down.sql')
const undoInRollbackOrder = async db => { await db.exec(readMigration('../rollback/20261229080100_caps_room_perm_drop_down.sql')); await db.exec(down) }
const { open, skip, world } = await compatWorlds()

const CLAIM = 'public.asn_relay_line_push_claim(text, bigint, integer)', CAPS = 'public.asn_relay_set_node_caps(text, jsonb)'
const ACK = 'public.asn_relay_ack(text, uuid[])', UPGRADE = 'relay.group_build_upgrade(uuid, text, text, integer, text, text[])'
const LIST = 'public.asn_relay_group_list(text, boolean, uuid)', WATCH = 'public.asn_relay_inbox_watch(boolean)'
const STATUS = 'public.asn_relay_sent_status(text, uuid[])'
const FNS = [CLAIM, CAPS, ACK, UPGRADE, LIST, WATCH, STATUS]
const ADDED = {
  [CLAIM]: [[" and rr.kind = 'group'"]],
  [CAPS]: [[", 'dm_sync'"]],
  [ACK]: [['  if exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = any(p_ids)) then\n    v_n := v_n + relay.dm_ack(p_node, null, null, p_ids);\n  end if;\n']],
  [UPGRADE]: [['  if v_n > 0 and relay.dm_rooms_on(p_user) then\n    v_copied := relay.pair_seed(v_id, v_src, p_user, p_src_node, v_n);\n  els', '  ']],
  [LIST]: [["r.kind = 'group' and "], [" and r.kind = 'group'"], ["\n    || case when p_owner then '{}'::jsonb else relay.pair_list_part(p_node, v_u) end"]],
  [WATCH]: [['relay.mail_waiting(r.id)', 'relay.messages where to_node = r.id and acked_at is null', 2], ['greatest((select max(', '(select max('],
    [', relay.pair_last_ack(r.id, u.to_agent)) as', ' as'], ['(exists (select', 'exists (select'], ['\n                   or relay.pair_last_ack(r.id, u.to_agent) is not null)']],
  [STATUS]: [["'replied_at', least((", "'replied_at', ("], ['), relay.dm_replied(m.id))', ')'], [' || relay.pair_sent_status(p_node, p_ids)'],
    ['\n    and not (relay.dm_rooms_on_node(p_node) and exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id))']],
}
const body = (db, fn) => one(db, 'select prosrc from pg_proc where oid = $1::regprocedure', [fn])
const bodies = async db => Object.fromEntries(await Promise.all(FNS.map(async fn => [fn, await body(db, fn)])))
const put = async (db, fn, text) => {
  const def = await one(db, 'select pg_get_functiondef($1::regprocedure)', [fn])
  await db.exec(def.replace(await body(db, fn), () => text))
}
const WATCH_OPEN = ['relay.mail_waiting(r.id) q\n                     where (q', 'relay.messages q where q.to_node = r.id and q.acked_at is null\n                       and (q', 2]
const without = (fn, text) => {
  for (const step of ADDED[fn]) {
    const [now, was = '', times = 1] = fn === WATCH && step[2] && text.includes(WATCH_OPEN[0]) ? WATCH_OPEN : step
    const parts = text.replaceAll("r0.kind = 'group' and ", "r.kind = 'group' and ").split(now)
    assert.equal(parts.length, times + 1, `${fn} ${now}`)
    text = parts.join(was)
  }
  return text
}

const mainScan = `from relay.rooms r
  left join lateral (`, ownScan = `from (select r0.* from relay.rooms r0 where r0.archived_at is null and r0.id in (select relay.member_room_ids(p_node, p_owner, v_u, v_t)) offset 0) r
  left join lateral (`
const swap = (s, a, b) => { assert.equal(s.split(a).length, 2, a); return s.replace(a, () => b) }
const NO_NOTICE = "            and coalesce(r.kind, '') not like 'notice:%'\n"
const other = (s, fn) => {
  if (fn === LIST && s.includes(mainScan)) return swap(swap(s, mainScan, ownScan), /on true\n  where r\.archived_at is null\n[^;]+?\n    \);\n/.exec(s)[0], 'on true;\n')
  if (fn === WATCH && !s.includes('q.acked_at is null')) return s.replaceAll(' where to_node = r.id and acked_at is null group by to_agent) u', ` q where q.to_node = r.id and q.acked_at is null
                       and (q.to_partner_id is null or exists (select 1 from relay.roster w where w.node = r.id and w.partner_id = q.to_partner_id))
                     group by to_agent) u`)
  if (fn === WATCH && s.includes("v_mins || ' 分鐘。")) return s.replaceAll("v_mins || ' 分鐘。", "relay.wait_text(v_mins) || '。")
  if (fn === STATUS) return s.includes(NO_NOTICE) ? swap(s, NO_NOTICE, '') : swap(s, 'where r.reply_to = m.id\n', `where r.reply_to = m.id\n${NO_NOTICE}`)
  return swap(s, '\nbegin\n', '\nbegin\n  perform 1;\n')
}

test('#3069 七支既有函式在現有那一版上各多一步：別張先改過的原樣留著、重跑不再加、回復檔只拿掉自己加的、換行是 CRLF 也接得上', { skip }, async () => {
  const { db } = await open({ upto: STEPS })
  const before = await bodies(db)
  await db.exec(up)
  const after = await bodies(db)
  for (const fn of FNS) assert.equal(without(fn, after[fn]), before[fn], fn)
  await db.exec(up)
  assert.deepEqual(await bodies(db), after)
  await db.exec(down)
  assert.deepEqual(await bodies(db), before)
  await db.exec(down)
  assert.deepEqual(await bodies(db), before)
  const others = {}
  for (const fn of FNS) {
    others[fn] = other(before[fn], fn)
    assert.notEqual(others[fn], before[fn], fn)
    await put(db, fn, others[fn].replaceAll('\n', '\r\n'))
  }
  await db.exec(up)
  const both = await bodies(db)
  for (const fn of FNS) assert.equal(without(fn, both[fn]), others[fn], fn)
  await db.exec(down)
  assert.deepEqual(await bodies(db), others)
  for (const sql of [up, down]) {
    assert.deepEqual(destructiveParts(sql), [])
    assert.match(sql, /^begin;\n\nset local lock_timeout = '5s';$/m)
  }
})

for (const [fn, from, to] of [
  [CLAIM, 'rr.archived_at is null;', 'true;'],
  [CAPS, "'room_perm'", "'room_perms'"],
  [ACK, 'get diagnostics v_n = row_count;', 'v_n := 0;'],
  [UPGRADE, 'if v_n > 0 then', 'if v_n >= 1 then'],
  [LIST, ') x)) end;', ')x)) end;'],
  [WATCH, 'acked_at is null', 'acked_at isnull'],
  [STATUS, 'min(r.created_at)', 'max(r.created_at)'],
]) {
  test(`#3069 接不上去時整支停下，不會默默漏掉：${fn.replace(/\(.*/, '')}`, { skip }, async () => {
    const { db } = await open({ upto: STEPS })
    const was = await body(db, fn)
    assert.ok(was.includes(from))
    await put(db, fn, was.replace(from, () => to))
    const before = await bodies(db)
    await assert.rejects(db.exec(up), /內容和預期不同/)
    await db.exec('rollback')
    assert.deepEqual(await bodies(db), before)
  })
}

const alias = w => one(w.db, `select public.asn_person_alias('${U1}')`)
const seeds = (w, room) => all(w.db, 'select body from relay.room_messages where room_id = $1 and is_seed order by seq', [room]).then(rows => rows.map(r => r.body))
const upgrade = async (w, name) => {
  const g = await w.rpc('asn_relay_group_upgrade', { p_user: U1, p_node: PHN, p_src_node: W1, p_src_agent: name, p_seed: 40, p_name: null, p_extra: [`${W2}~p02`] })
  assert.ok(g.id, JSON.stringify(g))
  return seeds(w, g.id)
}
const later = db => db.exec(`update relay.messages set created_at = created_at - interval '1 minute'; update relay.room_messages set at = at - interval '1 minute'`)

test('#3069 升級成群組認夥伴不認名字：以前同名那位的對話不會混進來，改名前的照樣帶著；舊信與兩人對話都是', { skip }, async () => {
  const w = await world({ on: false })
  const to = await alias(w)
  const talk = async (name, what) => {
    for (const r of [await w.phone.send(W1, name, `給${what}`), await w.cli(W1, name).send(PHN, to, `${what}回`)]) assert.equal(r.status, 200, JSON.stringify(r.body))
    await later(w.db)
  }
  const newName = async () => {
    await w.db.exec(`update relay.partners set current_name = '舊人' where partner_id = '${P1}';
      insert into relay.partners(partner_id, tenant_id, node, current_name) values ('p_0000000000000000000c', '${T1}', '${W1}', 'p01');
      insert into relay.roster(node, name, engine, seen_at) values ('${W1}', '舊人', 'claude', now()) on conflict do nothing`)
  }
  await talk('p01', '前一位舊信')
  await w.turn(true)
  await talk('p01', '前一位對話')
  await newName()
  await talk('p01', '這一位對話')
  await talk('舊人', '前一位改名後')
  await w.turn(false)
  await talk('p01', '這一位舊信')
  await w.turn(true)
  assert.equal(await one(w.db, `select count(*)::int from relay.rooms where kind = 'pair'`), 2)
  assert.deepEqual(await upgrade(w, 'p01'), ['給這一位對話', '這一位對話回', '給這一位舊信', '這一位舊信回'])
  assert.deepEqual(await upgrade(w, '舊人'), ['給前一位舊信', '前一位舊信回', '給前一位對話', '前一位對話回', '給前一位改名後', '前一位改名後回'])
})

const lists = async w => {
  const view = async (node, user) => {
    const l = await w.rpc('asn_relay_group_list', { p_node: node, p_owner: false, p_signed_user: user })
    return [l.rooms.map(r => r.name), (l.left_rooms ?? []).length, l.pairs?.length ?? null]
  }
  await w.db.exec(`update relay.asn_presence set updated_at = now()`)
  await w.rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  const now = [await view(PHN, U1), await view(W1, null)]
  await w.db.exec(`update relay.room_members m set left_at = now(), member = case when m.identity = 'u:${U1}' then '~u:${U1}' else m.member end from relay.rooms r where r.id = m.room_id and r.kind = 'pair'`)
  return [...now, (await view(PHN, U1))[1]]
}

test('#3069 群組清單：只列群組、離開過的也只算群組，兩人對話另外列；拿掉那三步就混在一起', { skip }, async () => {
  const w = await world()
  await w.phone.send(W1, 'p01', '一')
  assert.deepEqual(await lists(w), [[['案子'], 0, 1], [['案子'], 0, 1], 0])
  const bad = await world()
  await bad.phone.send(W1, 'p01', '一')
  await undoInRollbackOrder(bad.db)
  const [me, , left] = await lists(bad)
  assert.deepEqual([me[0].length, me[2], left], [2, null, 1])
})

test('#3069 還原驗證：四步拿掉以後，兩人對話的信確認不了、升級帶不到、能力回報被退、群組推播會拿兩人對話', { skip }, async () => {
  const check = async w => {
    await w.db.exec(`insert into relay.line_identities(line_user_id, user_id, auth_email) values ('U00000000000000000000000000000001', '${U1}', 'a@x.y')`)
    const sent = await w.phone.send(W1, 'p01', '一')
    await w.ai1.send(PHN, await alias(w), '二')
    const room = await one(w.db, `select id from relay.rooms where kind = 'pair'`)
    return [
      (await w.w1.ack([sent.body.id])).acked, await upgrade(w, 'p01'),
      await w.rpc('asn_relay_set_node_caps', { p_node: PC, p_caps: { dm_sync: 1 } }),
      (await w.rpc('asn_relay_line_push_claim', { p_room: room, p_seq: null, p_day_max: 5 })).targets.length,
    ]
  }
  assert.deepEqual(await check(await world()), [1, ['一', '二'], { ok: true }, 0])
  const bad = await world()
  await undoInRollbackOrder(bad.db)
  assert.deepEqual(await check(bad), [0, [], { error: 'bad_request' }, 1])
})

const GROUP_ONLY = {
  'relay.room_is_member': 1, 'relay.room_human_member': 1, 'relay.room_in_tenant': 1, 'relay.room_host': 1,
  'relay.group_limit_hit': 2, 'relay.report_can_read': 1, 'public.asn_relay_attach_access': 1, 'public.asn_relay_group_list': 2,
}
const missingGroupOnly = async db => {
  const out = []
  for (const [fn, times] of Object.entries(GROUP_ONLY)) {
    const [schema, name] = fn.split('.')
    const rows = await all(db, 'select p.prosrc s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1 and p.proname = $2', [schema, name])
    if (!rows.length || rows.some(r => r.s.split("kind = 'group'").length - 1 < times)) out.push(fn)
  }
  return out
}

test('#3069 全部更新檔依序套完，八支函式的最後定義都還只看群組；後面的更新檔蓋掉就紅', { skip }, async () => {
  const { db } = await open()
  assert.deepEqual(await missingGroupOnly(db), [])
  await db.exec(runnable(readMigration('20261224488600_no_sitewide_scan.sql')))
  assert.deepEqual(await missingGroupOnly(db), ['public.asn_relay_group_list'])
})
