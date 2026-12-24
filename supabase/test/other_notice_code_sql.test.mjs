import { closeAtEnd } from './_pglite_close.mjs'
import { assertOnlyCodeAdded, bootAll, codesUsed, readBack, sentAll, skip } from './_notice_code_kit.mjs'
import { assertNotice, en, zh } from './_notice_render.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

const F = '20261225190000_other_notice_code.sql'
const PC = 'wrk9b2'
const USER = '11111111-1111-1111-1111-111111111111'

test('#6510 靜態：原本的每一行都還在、順序沒變，只多了代碼與參數；回復檔換回上一版', () => {
  for (const [name, prev] of [['misroute_notice', '20261124100000_unnamed_device_label.sql'], ['app_crash_notice', '20261209300000_app_crash_notice.sql'], ['outbox_bad_notice', '20261112900000_outbox_bad_notice.sql'],
    ['no_plugin_notice', '20261221100000_no_plugin_notice.sql'], ['web_touch', '20261221545000_web_idle_choice.sql']]) assertOnlyCodeAdded(F, `public.asn_relay_${name}`, prev)
  assertOnlyCodeAdded(F, 'public.asn_relay_inbox_watch', '20261219160000_inbox_watch_quota_line.sql', ['string_agg(x.nm, '])
  assert.match(readBack(F), /drop function if exists public\.asn_relay_inbox_quota_list\(text\);/)
})

const call = (sql, args = []) => db => db.query(`select ${sql}`, args)
const unnamed = act => async db => { await db.query(`update relay.nodes set name = '' where id = $1`, [PC]); await act(db); await db.query(`update relay.nodes set name = '30家用' where id = $1`, [PC]) }
const mail = async (db, agent, minutes, acked = false) => db.query(`insert into relay.messages (tenant_id, from_node, to_node, to_agent, body, created_at, acked_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'phn1a1', $1, $2, 'x', now() - make_interval(mins => $3), case when $4 then now() - interval '2 hours' end)`, [PC, agent, minutes, acked])
const quotas = (...rows) => `create or replace function public.asn_relay_partner_quota(p_partner text) returns jsonb language sql as $$ select ($q$${JSON.stringify(rows)}$q$::jsonb) -> (substr(p_partner, 3)::int) $$;`
const RESET = '2026-12-25T01:30:00Z'

const watch = ({ agents, state = {}, rows = [], recover = false }) => async db => {
  await db.query('delete from relay.inbox_watch')
  for (const [i, name] of agents.entries()) { await mail(db, name, 180, true); if (!recover) { await mail(db, name, 90 - i); await db.query(`update relay.messages set to_partner_id = $2 where to_agent is not distinct from $1 and to_node = $3`, [name, rows[i] ? `p_${i}` : null, PC]) } }
  await db.exec(rows.length ? quotas(...rows) : 'select 1')
  await db.query(`insert into relay.inbox_watch (node, state, stuck_since, alert_since, notified_at, episode_oldest_at, updated_at) values ($1, 'stuck', now() - interval '40 minutes', now() - interval '40 minutes', $2, now() - interval '95 minutes', now())`,
    [PC, state.notified ? new Date(Date.now() - state.notified * 60_000).toISOString() : null])
  await db.query('select public.asn_relay_inbox_watch(true)')
  await db.query(`delete from relay.messages where to_node = $1 and coalesce(kind, '') not like 'notice:%'`, [PC])
}

const SCENES = [
  ['轉交錯，不知道哪一封', call('public.asn_relay_misroute_notice($1)', [PC]), 'misroute'],
  ['轉交錯，知道哪一封', call(`public.asn_relay_misroute_notice($1, 'bbbbbbbb-0000-0000-0000-000000000001')`, [PC]), 'misroute'],
  ['意外關閉', call('public.asn_relay_app_crash_notice($1)', [PC]), 'app_crash'],
  ['寄件匣壞了', call('public.asn_relay_outbox_bad_notice($1)', [PC]), 'outbox_bad'],
  ['沒接外掛', call('public.asn_relay_no_plugin_notice($1)', [PC]), 'no_plugin'],
  ['沒接外掛，電腦沒名字', unnamed(call('public.asn_relay_no_plugin_notice($1)', [PC])), 'no_plugin'],
  ['新的瀏覽器', call(`public.asn_relay_web_touch('${USER}', gen_random_uuid(), repeat('a', 64), 'Chrome（Windows）')`), 'web_login'],
  ['卡住，一位', watch({ agents: ['小文'], rows: [{ state: 'ok' }] }), 'inbox_watch'],
  ['卡住，兩位，其中一個是這台本身', watch({ agents: [null, '小文'], rows: [null, { state: 'unknown' }] }), 'inbox_watch'],
  ['卡住，四位，額度各不同', watch({ agents: ['甲', '乙', '丙', '丁'], rows: [{ state: 'exhausted', window: 'five_hour', resets_at: RESET }, { state: 'exhausted', window: 'weekly', resets_at: RESET }, { state: 'stale', read_at: RESET }, { state: 'exhausted', window: 'other', resets_at: RESET }] }), 'inbox_watch'],
  ['一天後再提醒', watch({ agents: ['甲', '乙', '丙'], state: { notified: 25 * 60 }, rows: [{ state: 'ok' }] }), 'inbox_watch'],
  ['恢復', watch({ agents: ['小文'], state: { notified: 30 }, recover: true }), 'inbox_watch'],
]

test('#6510 每一種情形：繁中查表後跟內文逐字相同，英文也查得完整，參數不多不少', { skip }, async () => {
  const db = await bootAll(), hit = new Set()
  for (const [label, act, topic] of SCENES) {
    await act(db)
    const rows = (await sentAll(db)).filter(r => r.topic === topic)
    assert.equal(rows.length, 1, `${label}：寄出 ${rows.length} 種`)
    try { assertNotice(rows[0]) } catch (e) { e.message = `${label}：${e.message}`; throw e }
    assert.ok(rows[0].code.startsWith(`notice.${topic}.`), label)
    for (const c of codesUsed(rows[0])) hit.add(c)
  }
  const keys = t => Object.keys(t).filter(k => /^notice\.(misroute|app_crash|outbox_bad|no_plugin|web_login|inbox_watch)\./.test(k)).sort()
  assert.deepEqual([...hit].sort(), keys(zh), '字串表的每一句都有情形用到')
  assert.deepEqual(keys(en), keys(zh))
})

test('#6510 中文內文跟改之前逐字相同', { skip }, async () => {
  const now = await bootAll(), before = await bootAll(readBack(F))
  for (const [label, act, topic] of SCENES) {
    const [a, b] = await Promise.all([now, before].map(async db => { await act(db); return (await sentAll(db)).filter(r => r.topic === topic) }))
    assert.equal(a.length, 1, label)
    assert.deepEqual(a.map(r => r.body.replace(/\d\d:\d\d（台北時間）/, '')), b.map(r => r.body.replace(/\d\d:\d\d（台北時間）/, '')), label)
    assert.deepEqual([b[0].code, b[0].params], [null, null], label)
  }
})

test('#6510 額度那一段讀不到時：照舊寄、寫查不到；一般角色叫不動新函式', { skip }, async () => {
  const db = await bootAll()
  await db.exec(`create or replace function public.asn_relay_partner_quota(p_partner text) returns jsonb language plpgsql as $$ begin raise exception 'x'; end $$;`)
  await watch({ agents: ['小文'], rows: [] })(db)
  await sentAll(db)
  await mail(db, '小文', 180, true); await mail(db, '小文', 60)
  await db.query(`update relay.messages set to_partner_id = 'p_0' where to_node = $1`, [PC])
  const r = (await db.query('select public.asn_relay_inbox_quota_list($1) list, public.asn_relay_inbox_quota_line($1) line', [PC])).rows[0]
  assert.deepEqual(r, { list: '@notice.inbox_watch.quota_unknown', line: '額度：查不到' })
  for (const role of ['anon', 'authenticated']) assert.equal((await db.query(`select has_function_privilege('${role}', 'public.asn_relay_inbox_quota_list(text)', 'execute') r`)).rows[0].r, false, role)
})

closeAtEnd()
