import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createLedgerGate } from '../../app/ui/lib/link/ledger-gate.mjs'
import { createMemoryLedger } from '../../app/ui/lib/link/ledger-memory.mjs'
import { withTalkLedger } from '../../app/ui/lib/link/ledger-talks.mjs'
import { makeRelayApi } from '../../app/ui/lib/core/tauri.mjs'
import { historyBody } from '../../app/ui/lib/web/web-requests.mjs'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { readMigration } from '../tools/schema-lib.mjs'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { bare, compatWorlds, fnOf, lastBody } from './_dm_world.mjs'
import { one, PHN, P1, U1, W1, WEB } from './_dm_fixture.mjs'

closeAtEnd()
const { skip, world } = await compatWorlds()
const FILE = '20261229850000_chat_history_room_seq'

const later = db => db.exec(`update relay.messages set created_at = created_at - interval '1 minute'; update relay.room_messages set at = at - interval '1 minute'`)
const talk = async (w, what) => {
  const alias = await one(w.db, 'select public.asn_person_alias($1)', [U1])
  for (const r of [await w.phone.send(W1, 'p01', `給${what}`), await w.ai1.send(PHN, alias, `${what}回`)]) assert.equal(r.status, 200, JSON.stringify(r.body))
  await later(w.db)
}

function screens(w, on) {
  const wire = []
  const api = makeRelayApi(async (cmd, args) => {
    assert.equal(cmd, 'relay_chat_history')
    const body = historyBody(args)
    const r = await w.ok(w.e.call(WEB, U1, 'chat_history', body))
    wire.push({ held: body.held, bodies: r.messages.map(m => m.body) })
    return structuredClone(r)
  })
  const gate = createLedgerGate({ ledger: createMemoryLedger() })
  gate.note({ dm_rooms: on })
  return { wire, plain: api, led: withTalkLedger(api, gate) }
}

test('#5162 好友對話的歷史：從帳本讀和從後台讀逐字相同，帳本有的那幾則後台不再給內文', { skip }, async () => {
  const w = await world({ on: false })
  await talk(w, '打開前')
  await w.turn(true)
  const { wire, plain, led } = screens(w, true)
  const same = async (...page) => {
    const got = await led.history(W1, 'p01', P1, ...page), sent = wire.at(-1)
    assert.deepEqual(got, await plain.history(W1, 'p01', P1, ...page))
    return { sent, got }
  }
  for (const what of ['一', '二', '三']) await talk(w, what)
  const first = await same()
  assert.equal(first.sent.held, undefined)
  assert.deepEqual(first.got.messages.map(m => m.body), ['給打開前', '打開前回', '給一', '一回', '給二', '二回', '給三', '三回'])
  await talk(w, '四')
  const next = await same()
  assert.deepEqual(next.sent.bodies, ['給打開前', '打開前回', ...Array(6).fill(undefined), '給四', '四回'])
  assert.deepEqual([next.sent.held.from, next.sent.held.to], [1, 6])
  const cut = next.got.messages[4].created_at
  const older = await same(cut, 3)
  assert.equal(older.got.messages.length, 3)
  const all = await same()
  assert.equal(all.sent.bodies.filter(b => b !== undefined).length, 2, '只剩打開開關前那兩封還要問內文')
})

test('#5162 開關關著：舊信已經搬過的也不帶 room、seq；帶了 held 回的一樣', { skip }, async () => {
  const w = await world()
  await w.moved({ rows: [{ id: randomUUID(), node: W1, agent: 'p01' }], body: '已經搬過' })
  await w.turn(false)
  await talk(w, '一')
  const { wire, led } = screens(w, false)
  const r = await led.history(W1, 'p01', P1)
  assert.equal(wire[0].held, undefined)
  assert.deepEqual(r.messages.map(m => m.body).sort(), ['一回', '已經搬過', '給一'].sort())
  assert.ok(r.messages.every(m => !('room' in m) && !('seq' in m)))
  const asked = await w.ok(w.e.call(WEB, U1, 'chat_history', { node: W1, agent: 'p01', partner_id: P1, held: { room: 'dm-00000000000000000000', from: 1, to: 99 } }))
  assert.deepEqual(asked.messages, r.messages)
})

test('#5162 migration 只換一支函式、不刪東西；退回檔回到前一版', () => {
  const sql = readMigration(`${FILE}.sql`)
  assert.deepEqual(destructiveParts(sql), [])
  assert.equal(sql.match(/create or replace function/g).length, 1)
  const down = readFileSync(new URL(`../rollback/${FILE}_down.sql`, import.meta.url), 'utf8')
  assert.equal(fnOf(bare(down), 'public.asn_chat_history'), lastBody('public.asn_chat_history', FILE))
})
