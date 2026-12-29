import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ME_KEY, ROOM, roomBackend } from '../helpers/ledger-room-rig.mjs'
import { phoneCommands } from '../smoke/probes/phoneShell.mjs'
import { withoutHeldTalk } from '../../../supabase/functions/_shared/held_rows.ts'
import * as hostSeam from '../../ui/lib/core/host.mjs'
import { createMemoryLedger } from '../../ui/lib/link/ledger-memory.mjs'
import { DEFAULT_IMPLS, transportsFor } from '../../ui/shells/transports.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { U } from '../fake-relay.mjs'

const DM = 'dm-0123456789abcdef0123', PID = 'p_0123456789abcdef0123'
const at = n => new Date(Date.parse('2026-12-29T01:00:00Z') + n * 1000).toISOString()
const talk = n => ({ id: U(n), dir: n % 2 ? 'me' : 'them', body: `第 ${n} 則`, created_at: at(n), from_node: 'W', attachments: [], room: DM, seq: n })
const LEDGER = /^android_ledger_/

function phone(t, { on = true, broken = false, gone = false } = {}) {
  const b = roomBackend(), book = createMemoryLedger(), calls = [], talks = [talk(1), talk(2)]
  b.on = on
  b.say('一'); b.mine('二')
  const state = { broken, gone }
  const native = {
    relay_rooms: () => b.rooms(),
    android_room_read: async ({ heldTo, ...a }) => { if (state.gone) throw new Error('HTTP 403 not_member'); return { ...await b.readRoom({ ...a, held_to: heldTo }), key: ME_KEY } },
    relay_chat_history: ({ held }) => ({ messages: withoutHeldTalk(talks, held), key: ME_KEY }),
    android_ledger_read: ({ room, from, to }) => book.read(room, { from, to }),
    android_ledger_take: ({ room, page }) => { if (page.key !== ME_KEY) throw new Error('not_yours'); return { ok: book.take(room, page) } },
    android_ledger_land: ({ room, messages }) => { book.land(room, messages); return { ok: true } },
    android_ledger_leave: ({ room }) => { book.drop(room); return { ok: true } },
  }
  const before = hostSeam.host
  hostSeam.setHost(hostSeam.makeHost({ core: { invoke: async (cmd, args) => {
    calls.push(structuredClone([cmd, args ?? {}]))
    if (state.broken && LEDGER.test(cmd)) throw 'not_writer'
    return JSON.parse(JSON.stringify(await native[cmd](args ?? {})))
  } } }))
  t.after(() => hostSeam.setHost(before))
  const lines = []
  t.mock.method(console, 'info', (...a) => { lines.push(a.join(' ')) })
  return { b, state, talks, lines, calls, sent: cmd => calls.filter(c => c[0] === cmd).map(c => c[1]), ledgerCalls: () => calls.filter(c => LEDGER.test(c[0])), api: transportsFor(capsAndroid) }
}

const ask = (over = {}) => ({ room: ROOM, agent: null, since: 0, limit: 50, mark: true, ...over })
const bodies = r => r.messages.map(m => m.body)

test('手機的群組對話：第一次存進手機，第二次內文從手機拿，後台少傳', async t => {
  const p = phone(t)
  await p.api.rooms.rooms()
  await p.api.rooms.read(ask())
  assert.deepEqual(bodies(await p.api.rooms.read(ask())), ['一', '二'])
  assert.deepEqual(p.sent('android_room_read').map(a => a.heldTo), [undefined, 2])
  assert.equal(p.sent('android_room_read').some(a => 'held_to' in a), false, '手機的指令認的是 heldTo')
  const page = p.sent('android_ledger_take')[0].page
  assert.deepEqual([page.key, page.seen, page.since, page.last_seq, page.full], [ME_KEY, true, 0, 2, false])
  assert.deepEqual(p.lines, [])
})

test('手機的好友對話：同一份帳本，告訴後台有哪一段；每一則都帶本人那一格', async t => {
  const p = phone(t)
  await p.api.rooms.rooms()
  await p.api.relay.history('W', 'W-政策', PID)
  p.talks.push(talk(3))
  assert.deepEqual(bodies(await p.api.relay.history('W', 'W-政策', PID)), ['第 1 則', '第 2 則', '第 3 則'])
  assert.deepEqual(p.sent('relay_chat_history').map(a => a.held), [undefined, { room: DM, from: 1, to: 2 }])
  const page = p.sent('android_ledger_take')[0].page
  assert.deepEqual([page.key, page.seen, page.since, page.last_seq], [ME_KEY, true, 0, 2])
  assert.deepEqual(page.messages.map(m => m.dir), ['me', 'them'], '少了 dir，手機會當成不是給本人的，不拿出來')
  assert.deepEqual(p.lines, [])
})

test('開關關著：手機送出的參數和現在逐字相同，帳本的指令一次都不叫', async t => {
  const p = phone(t, { on: false })
  await p.api.rooms.rooms()
  await p.api.rooms.read(ask()); await p.api.rooms.read(ask({ mark: false }))
  await p.api.relay.history('W', 'W-政策', PID); await p.api.relay.history('W', 'W-政策', PID)
  p.api.rooms.landed(ROOM, p.b.pushed(1))
  const history = { node: 'W', agent: 'W-政策', partnerId: PID, before: null, limit: null }
  assert.deepEqual(p.calls.slice(1), [['android_room_read', ask()], ['android_room_read', ask({ mark: false })], ['relay_chat_history', history], ['relay_chat_history', history]])
})

test('手機的帳本壞了、被佔著：畫面照後台的走，每次記一行', async t => {
  const p = phone(t, { broken: true })
  await p.api.rooms.rooms()
  assert.deepEqual(bodies(await p.api.rooms.read(ask())), ['一', '二'])
  assert.deepEqual(bodies(await p.api.relay.history('W', 'W-政策', PID)), ['第 1 則', '第 2 則'])
  assert.equal(p.lines.length, 3)
  assert.ok(p.lines.every(l => /not_writer/.test(l)), p.lines.join('\n'))
})

test('後台說已經不是成員：手機那一格收起來；連線送來的接著存', async t => {
  const p = phone(t)
  await p.api.rooms.rooms()
  await p.api.rooms.read(ask())
  p.b.say('三')
  p.api.rooms.landed(ROOM, p.b.pushed(3))
  await p.api.rooms.read(ask())
  assert.equal(p.sent('android_room_read').at(-1).heldTo, 3)
  p.state.gone = true
  await assert.rejects(p.api.rooms.read(ask()), /not_member/)
  assert.deepEqual(p.ledgerCalls().at(-1), ['android_ledger_leave', { room: ROOM }])
})

test('手機開起來就跑每天整理與撤銷清除；好友歷史補上是誰的', () => {
  const src = f => fs.readFileSync(new URL(`../../src-tauri/src/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(src('lib/setup.rs'), /#\[cfg\(target_os = "android"\)\]\n[^\n]*\n\s*tauri::async_runtime::spawn\(android::keep_ledger\(/)
  assert.match(src('lib/relay_ui_cmds.rs'), /#\[cfg\(target_os = "android"\)\]\n\s*let answer = crate::ledger_screen::with_reader_key\(answer, token\.as_deref\(\)\);/)
  assert.match(src('android/android.rs'), /pub async fn keep_ledger[\s\S]*?tidy_daily\([\s\S]*?wipe_if_removed\(/)
})

test('帳本的四個指令手機都有；電腦還沒接，照舊直接讀後台', async t => {
  const p = phone(t)
  const known = phoneCommands()
  for (const c of ['read', 'take', 'land', 'leave']) assert.ok(known.includes(`android_ledger_${c}`), c)
  assert.equal(transportsFor(capsDesktop).rooms, DEFAULT_IMPLS.desktop.rooms)
  assert.equal(transportsFor(capsDesktop).relay, DEFAULT_IMPLS.desktop.relay)
  assert.deepEqual(p.calls, [])
})
