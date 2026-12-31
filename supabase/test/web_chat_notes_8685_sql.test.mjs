import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { readMigration, runnable } from '../tools/schema-lib.mjs'
import { skip, world, phone, pc, browser, get, post, U1, PC, PHN, PID } from './_retry_world.mjs'

closeAtEnd()
const MIG = '20261228685000_web_chat_notes.sql'
const mig = readMigration(MIG), down = readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`)
const PREV = {
  'public.asn_relay_inbox': '20261227501300_pair_compat_hooks.sql',
  'relay.web_lane_targets': '20261224497000_web_offline_mail.sql',
  'relay.dm_waiting': '20261227501100_pair_compat.sql',
  'public.asn_relay_link_take': '20261227200000_link_take_pin.sql',
}
const fnOf = (sql, fn) => { const text = sql.replace(/\r/g, ''), at = text.indexOf(`create or replace function ${fn}(`); return text.slice(at, text.indexOf('$function$;', at)) }
const madeIn = sql => [...sql.matchAll(/create or replace function (\S+?)\(/g)].map(m => m[1])

test('#8685 靜態：只換這四支、多一支小函式；回復檔逐字換回上一版', () => {
  assert.deepEqual(madeIn(down), Object.keys(PREV))
  assert.deepEqual(madeIn(mig), ['relay.web_notes_since', ...Object.keys(PREV)])
  for (const [fn, file] of Object.entries(PREV)) assert.equal(fnOf(down, fn), fnOf(readMigration(file), fn), fn)
  for (const sql of [mig, down]) assert.doesNotMatch(sql, /--|delete from relay\.messages|alter table|drop table|to (anon|authenticated)\b/)
})

async function boot() {
  const w = await world({ pairs: false })
  const rows = async (sql, args = []) => (await w.db.query(sql, args)).rows
  await w.ok('asn_presence', { ...browser, body: { version: '0.4.0', status: 'online' } })
  await w.db.query(`insert into relay.asn_presence(node, window_name, version, status) values ($1, '手機畫面', '0.4.0', 'online')`, [PHN])
  const [{ id: web, bell_topic: bell }] = await rows(`select id, bell_topic from relay.nodes where kind = 'web'`)
  const [{ a: alias }] = await rows('select public.asn_person_alias($1) a', [U1])
  const seen = ago => w.db.query(`update relay.asn_presence set updated_at = now() - $2::interval where node = $1`, [web, ago])
  const pile = (kind, n, ago) => w.db.query(`insert into relay.messages(tenant_id, from_node, from_agent, to_node, to_agent, body, kind, from_partner_id, person_user, created_at)
    select tenant_id, $1, 'p01', $2, 'web', '第 ' || i || ' 則', $3, $4, $5, now() - $7::interval - make_interval(secs => i) from relay.nodes, generate_series(1, $6::int) i where id = $1`, [PC, web, kind, PID, U1, n, ago])
  return {
    ...w, rows, web, bell, seen, pile,
    note: (code = 'handover_ok') => w.ok('chat_note', post(pc, { partner_id: PID, code })),
    reply: body => w.ok('send', post(pc, { to_node: alias, from_agent: 'p01', body })),
    open: async (who = browser, query = {}) => (await w.ok('inbox', get(who, query))).messages,
    waiting: async () => (await rows('select count(*)::int n from relay.messages where to_node = $1 and acked_at is null', [web]))[0].n,
  }
}

test('#8685 網頁開著：換班結果當場收得到，收完就確認掉；手機與電腦收到的不變', { skip }, async () => {
  const w = await boot()
  assert.equal((await w.note()).notify, 'sent')
  const got = await w.open()
  assert.deepEqual(got.map(m => [m.kind, m.to_agent, m.from_agent, m.from_partner_id]), [['sys:handover_ok', 'web', 'p01', PID]])
  assert.equal((await w.ok('ack', post(browser, { ids: got.map(m => m.id) }))).acked, 1)
  assert.deepEqual([await w.waiting(), await w.open()], [0, []])
  const lanes = await w.rows(`select to_node from relay.messages where kind = 'sys:handover_ok'`)
  assert.deepEqual(lanes.map(r => r.to_node).filter(n => [PC, PHN].includes(n)).sort(), [PHN, PC].sort(), '手機與電腦也各有一列，不然下面什麼都沒量到')
  for (const who of [phone, pc]) assert.deepEqual((await w.open(who)).filter(m => m.kind?.startsWith('sys:')), [])
  assert.deepEqual((await w.open(phone, { agent: '手機畫面' })).map(m => m.kind), ['sys:handover_ok'])
})

test('#8685 補漏那條路也收得到小字', { skip }, async () => {
  const w = await boot()
  await w.note('ask_allowed')
  const { mail, has_more } = await w.ok('resume', post(browser, {}))
  assert.deepEqual([mail.map(m => m.kind), has_more], [['sys:ask_allowed'], false])
})

test('#8685 網頁關著累積再多小字，AI 的回信照樣留著；一般的信滿 100 封照舊不再留', { skip }, async () => {
  const w = await boot()
  await w.pile('sys:ask_allowed', 130, '2 hours')
  await w.seen('1 hour')
  await w.reply('關著時的回信')
  assert.deepEqual((await w.open()).map(m => m.body), ['關著時的回信'], '一小時以前的小字不湧進來，往來記錄裡有')
  await w.pile(null, 99, '2 hours')
  await w.reply('第 101 封')
  assert.equal((await w.rows(`select count(*)::int n from relay.messages where to_node = $1 and body = '第 101 封'`, [w.web]))[0].n, 0)
})

test('#8685 一小時內的小字照時間和回信排在一起，剛過一小時的不送', { skip }, async () => {
  const w = await boot()
  await w.pile('sys:ask_denied', 1, '61 minutes')
  await w.pile('sys:ask_allowed', 1, '50 minutes')
  await w.reply('回信')
  assert.deepEqual((await w.open()).map(m => m.kind ?? m.body), ['sys:ask_allowed', '回信'])
})

test('#8685 常駐連線：網頁收得到小字，手機與電腦照舊不推', { skip }, async () => {
  const w = await boot()
  await w.db.exec(`update relay.tenants set features = features || '{"link_push": true}'`)
  await w.note()
  const take = async topic => {
    const { data, error } = await w.rpc('asn_relay_link_take', { p_topics: [topic] })
    assert.equal(error, null, JSON.stringify(error))
    return data.flatMap(t => t.items).map(i => i.mail?.kind).filter(k => k?.startsWith('sys:'))
  }
  assert.deepEqual([await take(w.bell), await take(w.bell)], [['sys:handover_ok'], []])
  assert.deepEqual([await take('bell-phone'), await take('bell-pc')], [[], []])
})

test('#8685 重跑兩次一樣；回復後回到上一版，再套又好', { skip }, async () => {
  const w = await boot()
  await w.note()
  await w.db.exec(runnable(mig))
  assert.equal((await w.open()).length, 1)
  await w.db.exec(runnable(down))
  assert.deepEqual(await w.open(), [])
  await w.db.exec(runnable(mig))
  assert.equal((await w.open()).length, 1)
})
