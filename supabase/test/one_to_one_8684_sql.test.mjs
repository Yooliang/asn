import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { readMigration, runnable } from '../tools/schema-lib.mjs'
import { compatWorlds } from './_dm_world.mjs'
import { one, all, U1, T1, PHN, PC, W1, W2, P1 } from './_dm_fixture.mjs'

closeAtEnd()
const { open, skip, world } = await compatWorlds()
const FILES = ['20261228684000_chat_history_same_name', '20261228684100_sent_status_any_copy', '20261228684200_unarchive_old_name_key', '20261228684300_attach_peek_bytes']
const NEW = 'p_0000000000000000000c', HEIR = 'p_0000000000000000000d', OLD_KEY = 'n:wrk9b2/p01'

const alias = w => one(w.db, 'select public.asn_person_alias($1)', [U1])
const later = db => db.exec(`update relay.messages set created_at = created_at - interval '1 minute'; update relay.room_messages set at = at - interval '1 minute'`)
const sync = async (w, node, name, partner, session) => {
  await w.db.query(`insert into relay.roster(node, name, engine, seen_at) values ($1, $2, 'claude', now()) on conflict do nothing`, [node, name])
  const r = await w.rpc('asn_relay_partner_sync', { p_node: node, p_windows: JSON.stringify([{ name, engine: 'claude', session_id: session, partner_id: partner }]) })
  assert.equal(r.partners[0]?.partner_id, partner, JSON.stringify(r))
}
const talk = async (w, node, name, what) => {
  for (const r of [await w.phone.send(node, name, `給${what}`), await w.cli(node, name).send(PHN, await alias(w), `${what}回`)]) assert.equal(r.status, 200, JSON.stringify(r.body))
  await later(w.db)
}
const both = (...whats) => whats.flatMap(x => [`給${x}`, `${x}回`])
const seen = async (w, node, agent, partner_id, x = {}) => (await w.phone.history({ node, agent, partner_id, ...x })).map(m => m.body)

test('#8684 關掉一位、同名再開一位：各看各的對話；沒有代號的舊信兩邊照舊看得到，舊版沒帶代號照舊用名字', { skip }, async () => {
  const w = await world({ on: false })
  await talk(w, W1, 'p01', '舊信')
  await w.db.exec('update relay.messages set to_partner_id = null, from_partner_id = null')
  await talk(w, W1, 'p01', '前一位')
  await sync(w, W1, 'p01', NEW, 'sess-new-0001')
  await talk(w, W1, 'p01', '這一位')
  assert.deepEqual(await seen(w, W1, 'p01', NEW), both('舊信', '這一位'))
  assert.deepEqual(await seen(w, W1, 'p01', P1), both('舊信', '前一位'))
  assert.deepEqual(await seen(w, W1, 'p01', null), both('舊信', '前一位', '這一位'))
  const cut = (await w.phone.history({ node: W1, agent: 'p01', partner_id: NEW })).at(-1).created_at
  assert.deepEqual(await seen(w, W1, 'p01', NEW, { before: cut, limit: 2 }), ['舊信回', '給這一位'], '往上捲也不會帶到前一位')
})

test('#8684 兩人對話打開時也各看各的；還沒有代號的那段照舊看得到', { skip }, async () => {
  const w = await world({ on: false })
  await w.db.exec(`update relay.partners set current_name = null where partner_id = '${P1}'`)
  await w.turn(true)
  await talk(w, W1, 'p01', '還沒代號')
  await w.db.exec(`update relay.partners set current_name = 'p01' where partner_id = '${P1}'`)
  await talk(w, W1, 'p01', '前一位')
  await sync(w, W1, 'p01', NEW, 'sess-new-0001')
  await talk(w, W1, 'p01', '這一位')
  assert.deepEqual(await all(w.db, `select distinct from_identity f from relay.room_messages where from_identity like '%:%' and from_identity not like 'u:%' order by 1`),
    [{ f: OLD_KEY }, { f: `p:${P1}` }, { f: `p:${NEW}` }])
  assert.deepEqual(await seen(w, W1, 'p01', NEW), both('還沒代號', '這一位'))
  assert.deepEqual(await seen(w, W1, 'p01', P1), both('還沒代號', '前一位'))
  assert.deepEqual(await seen(w, W1, 'p01', null), both('還沒代號', '這一位'))
})

for (const on of [false, true]) test(`#8684 改名、換班、指定接班的那一位，前後對話都在（兩人對話${on ? '開' : '關'}）`, { skip }, async () => {
  const w = await world({ on })
  await sync(w, W1, 'p01', P1, 'sess-old-0001')
  await talk(w, W1, 'p01', '一開始')
  await sync(w, W1, '新名字', P1, 'sess-old-0002')
  await talk(w, W1, '新名字', '改名換班後')
  assert.deepEqual(await seen(w, W1, '新名字', P1), both('一開始', '改名換班後'))
  await sync(w, W2, '接的人', HEIR, 'sess-heir-001')
  await talk(w, W2, '接的人', '接班前')
  await w.db.exec(`update relay.roster set seen_at = now() - interval '1 day' where node = '${W1}'`)
  const r = await w.rpc('asn_relay_partner_succeed', { p_user: U1, p_caller: PHN, p_predecessor: P1, p_node: W2, p_name: '接的人' })
  assert.equal(r.partner_id, P1, JSON.stringify(r))
  await talk(w, W2, '接的人', '接班後')
  assert.deepEqual((await seen(w, W2, '接的人', P1)).sort(), both('一開始', '改名換班後', '接班前', '接班後').sort())
})

test('#8684 回給人的信投到幾台：任一台收到、確認、回覆，寄件的都查得到，時間取最早的；都沒收就是沒收', { skip }, async () => {
  const w = await world({ on: false })
  const sent = await w.ai1.send(PC, await alias(w), '做好了')
  assert.equal(sent.status, 200, JSON.stringify(sent.body))
  const id = sent.body.id, status = async () => (await w.ai1.status([id]))[0]
  const copies = () => all(w.db, 'select id, to_node, delivered_at::text d, acked_at::text a from relay.messages where coalesce(fanout_id, id) = $1', [id])
  assert.equal((await copies()).find(c => c.id === id).to_node, PC)
  assert.deepEqual(await status(), { id, delivered_at: null, acked_at: null, replied_at: null })
  const got = await w.phone.recv()
  assert.notEqual(got[0].id, id)
  const delivered = await status()
  assert.ok(delivered.delivered_at && !delivered.acked_at)
  await w.phone.ack([got[0].id])
  const acked = await status()
  assert.ok(acked.acked_at && !acked.replied_at)
  const shown = (await w.phone.history())[0]
  assert.deepEqual([acked.delivered_at, acked.acked_at], [shown.delivered_at, shown.acked_at], '跟往來記錄同一個時間')
  await later(w.db)
  const mine = (await w.pc.recv())[0]
  await w.pc.ack([mine.id])
  assert.deepEqual(await status(), acked, '別台晚一點才收，時間不往後跳')
  assert.equal((await w.phone.send(W1, 'p01', '收到', { reply_to: got[0].id })).status, 200)
  assert.ok((await status()).replied_at)
  assert.deepEqual(await w.ai2.status([id]), [], '別台寄的照舊查不到')
})

const archived = async w => Object.fromEntries((await one(w.db, 'select public.asn_relay_list($1)', [T1])).find(n => n.id === W1).agents.map(a => [a.name, a.archived]))
const archive = (w, partner, on) => w.rpc('asn_relay_partner_archive', { p_actor: PHN, p_signed_user: U1, p_node: W1, p_name: 'p01', p_partner_id: partner, p_archived: on })
const byName = async w => {
  await w.db.exec(`update relay.partners set current_name = null where partner_id = '${P1}'`)
  assert.deepEqual(await archive(w, null, true), { ok: true, archived: true })
  assert.deepEqual(await all(w.db, 'select key from relay.partner_archives'), [{ key: OLD_KEY }])
  await w.db.exec(`update relay.partners set current_name = 'p01' where partner_id = '${P1}'`)
  assert.equal((await archived(w)).p01, true)
}

for (const [how, partner] of [['帶代號', P1], ['舊版只帶名字', null]]) test(`#8684 以前用名字封存的，取消後名單上不再是封存，後來同名新開的也不會被當成封存（${how}）`, { skip }, async () => {
  const w = await world({ on: false })
  await byName(w)
  assert.deepEqual(await archive(w, partner, false), { ok: true, archived: false })
  assert.equal((await archived(w)).p01, false)
  await sync(w, W1, 'p01', NEW, 'sess-new-0001')
  assert.equal((await archived(w)).p01, false)
})

test('#8684 取消封存前一位，不會順手解開現在叫同一個名字的那一位', { skip }, async () => {
  const w = await world({ on: false })
  await byName(w)
  await w.db.exec('update relay.partner_archives set was_offline = false')
  await sync(w, W1, 'p01', NEW, 'sess-new-0001')
  await archive(w, NEW, true)
  await archive(w, P1, true)
  assert.deepEqual(await archive(w, P1, false), { ok: true, archived: false })
  assert.deepEqual(await all(w.db, 'select key from relay.partner_archives order by 1'), [{ key: OLD_KEY }, { key: NEW }])
  assert.equal((await archived(w)).p01, true)
  await archive(w, NEW, false)
  assert.equal((await archived(w)).p01, false)
})

const FNS = ['public.asn_chat_history(uuid,text,text,text,integer,text,timestamptz)', 'relay.pair_history(uuid,text,text,text,timestamptz,integer)', 'public.asn_relay_sent_status(text,uuid[])',
  'public.asn_relay_partner_archive(text,uuid,text,text,text,boolean)', 'public.asn_relay_attach_commit(text,uuid,integer,text,integer)']
const squash = s => s.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const state = async db => Object.fromEntries(await Promise.all(FNS.map(async f => [f, (await all(db, `select p.prosrc body, p.prosecdef definer, p.provolatile v, p.proconfig conf, p.proacl::text acl from pg_proc p where p.oid = $1::regprocedure`, [f]))
  .map(r => ({ ...r, body: squash(r.body) }))[0]])))

test('#8684 更新檔可以重跑、不刪資料；回復檔換回套用前的樣子，權限不變', { skip }, async () => {
  const { db: before } = await open({ upto: FILES[0] })
  const { db } = await open({ upto: '20261228684400' })
  const was = await state(before), now = await state(db)
  for (const f of FNS) {
    assert.notEqual(now[f].body, was[f].body, f)
    assert.deepEqual({ ...now[f], body: '' }, { ...was[f], body: '' }, f)
  }
  for (const f of FILES) {
    assert.deepEqual(destructiveParts(readMigration(`${f}.sql`)), [], f)
    await db.exec(runnable(readMigration(`${f}.sql`)))
  }
  assert.deepEqual(await state(db), now)
  for (const f of [...FILES].reverse()) await db.exec(runnable(readMigration(`../rollback/${f}_down.sql`)))
  assert.deepEqual(await state(db), was)
})
