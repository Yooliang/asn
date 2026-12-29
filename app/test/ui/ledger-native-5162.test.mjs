import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ME_KEY, ROOM, roomBackend } from '../helpers/ledger-room-rig.mjs'
import { phoneCommands } from '../smoke/probes/phoneShell.mjs'
import { withoutHeldTalk } from '../../../supabase/functions/_shared/held_rows.ts'
import * as hostSeam from '../../ui/lib/core/host.mjs'
import { createMemoryLedger } from '../../ui/lib/link/ledger-memory.mjs'
import { transportsFor } from '../../ui/shells/transports.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { U } from '../fake-relay.mjs'

const DM = 'dm-0123456789abcdef0123', PID = 'p_0123456789abcdef0123'
const at = n => new Date(Date.parse('2026-12-29T01:00:00Z') + n * 1000).toISOString()
const talk = n => ({ id: U(n), dir: n % 2 ? 'me' : 'them', body: `第 ${n} 則`, created_at: at(n), from_node: 'W', attachments: [], room: DM, seq: n })
const LEDGER = /^ledger_screen_/
const ENDS = [['手機', capsAndroid, 'android_room_read'], ['電腦', capsDesktop, 'relay_room_read']]

function native(t, caps, readCmd, { on = true, broken = false, gone = false, nobody = false } = {}) {
  const b = roomBackend(), book = createMemoryLedger(), calls = [], talks = [talk(1), talk(2)]
  b.on = on
  b.say('一'); b.mine('二')
  const state = { broken, gone }
  const cmds = {
    relay_rooms: () => b.rooms(),
    [readCmd]: async ({ heldTo, ...a }) => { if (state.gone) throw new Error('HTTP 403 not_member'); return { ...await b.readRoom({ ...a, held_to: heldTo }), key: ME_KEY } },
    relay_chat_history: ({ held }) => ({ messages: withoutHeldTalk(talks, held), key: ME_KEY }),
    ledger_screen_read: ({ room, from, to }) => book.read(room, { from, to }),
    ledger_screen_take: ({ room, page }) => { if (page.key !== ME_KEY) throw new Error('not_yours'); return { ok: book.take(room, page) } },
    ledger_screen_land: ({ room, messages }) => { book.land(room, messages); return { ok: true } },
    ledger_screen_leave: ({ room }) => { book.drop(room); return { ok: true } },
  }
  const before = hostSeam.host
  hostSeam.setHost(hostSeam.makeHost({ core: { invoke: async (cmd, args) => {
    calls.push(structuredClone([cmd, args ?? {}]))
    if (state.broken && LEDGER.test(cmd)) throw 'not_writer'
    if (nobody && LEDGER.test(cmd)) return { ok: true, messages: [], missing: [], kept: false }
    return JSON.parse(JSON.stringify(await cmds[cmd](args ?? {})))
  } } }))
  t.after(() => hostSeam.setHost(before))
  const lines = []
  t.mock.method(console, 'info', (...a) => { lines.push(a.join(' ')) })
  return { b, state, talks, lines, calls, sent: cmd => calls.filter(c => c[0] === cmd).map(c => c[1]), ledgerCalls: () => calls.filter(c => LEDGER.test(c[0])), api: transportsFor(caps) }
}

const ask = (over = {}) => ({ room: ROOM, agent: null, since: 0, limit: 50, mark: true, ...over })
const bodies = r => r.messages.map(m => m.body)

for (const [end, caps, readCmd] of ENDS) {
  test(`${end}的群組對話：第一次存進本機，第二次內文從本機拿，後台少傳`, async t => {
    const p = native(t, caps, readCmd)
    await p.api.rooms.rooms()
    await p.api.rooms.read(ask())
    assert.deepEqual(bodies(await p.api.rooms.read(ask())), ['一', '二'])
    assert.deepEqual(p.sent(readCmd).map(a => a.heldTo), [undefined, 2])
    assert.equal(p.sent(readCmd).some(a => 'held_to' in a), false, '本機的指令認的是 heldTo')
    const page = p.sent('ledger_screen_take')[0].page
    assert.deepEqual([page.key, page.seen, page.since, page.last_seq, page.full], [ME_KEY, true, 0, 2, false])
    assert.deepEqual(p.lines, [])
  })

  test(`${end}的好友對話：同一份帳本，告訴後台有哪一段；每一則都帶本人那一格`, async t => {
    const p = native(t, caps, readCmd)
    await p.api.rooms.rooms()
    await p.api.relay.history('W', 'W-政策', PID)
    p.talks.push(talk(3))
    assert.deepEqual(bodies(await p.api.relay.history('W', 'W-政策', PID)), ['第 1 則', '第 2 則', '第 3 則'])
    assert.deepEqual(p.sent('relay_chat_history').map(a => a.held), [undefined, { room: DM, from: 1, to: 2 }])
    const page = p.sent('ledger_screen_take')[0].page
    assert.deepEqual([page.key, page.seen, page.since, page.last_seq], [ME_KEY, true, 0, 2])
    assert.deepEqual(page.messages.map(m => m.dir), ['me', 'them'], '少了 dir，本機會當成不是給本人的，不拿出來')
    assert.deepEqual(p.lines, [])
  })

  test(`開關關著：${end}送出的參數和現在逐字相同，帳本的指令一次都不叫`, async t => {
    const p = native(t, caps, readCmd, { on: false })
    await p.api.rooms.rooms()
    await p.api.rooms.read(ask()); await p.api.rooms.read(ask({ mark: false }))
    await p.api.relay.history('W', 'W-政策', PID); await p.api.relay.history('W', 'W-政策', PID)
    p.api.rooms.landed(ROOM, p.b.pushed(1))
    const history = { node: 'W', agent: 'W-政策', partnerId: PID, before: null, limit: null }
    assert.deepEqual(p.calls.slice(1), [[readCmd, ask()], [readCmd, ask({ mark: false })], ['relay_chat_history', history], ['relay_chat_history', history]])
  })

  test(`${end}的帳本壞了：畫面照後台的走，每次記一行`, async t => {
    const p = native(t, caps, readCmd, { broken: true })
    await p.api.rooms.rooms()
    assert.deepEqual(bodies(await p.api.rooms.read(ask())), ['一', '二'])
    assert.deepEqual(bodies(await p.api.relay.history('W', 'W-政策', PID)), ['第 1 則', '第 2 則'])
    assert.equal(p.lines.length, 3)
    assert.ok(p.lines.every(l => /not_writer/.test(l)), p.lines.join('\n'))
  })

  test(`${end}沒有登入：帳本是空的，照舊整頁問後台，不當成出錯一直記`, async t => {
    const p = native(t, caps, readCmd, { nobody: true })
    await p.api.rooms.rooms()
    await p.api.rooms.read(ask())
    assert.deepEqual(bodies(await p.api.rooms.read(ask())), ['一', '二'])
    await p.api.relay.history('W', 'W-政策', PID)
    assert.deepEqual(bodies(await p.api.relay.history('W', 'W-政策', PID)), ['第 1 則', '第 2 則'])
    assert.deepEqual([...p.sent(readCmd).map(a => a.heldTo), ...p.sent('relay_chat_history').map(a => a.held)], [undefined, undefined, undefined, undefined])
    assert.deepEqual(p.lines, [])
  })

  test(`後台說已經不是成員：${end}那一格收起來；連線送來的接著存`, async t => {
    const p = native(t, caps, readCmd)
    await p.api.rooms.rooms()
    await p.api.rooms.read(ask())
    p.b.say('三')
    p.api.rooms.landed(ROOM, p.b.pushed(3))
    await p.api.rooms.read(ask())
    assert.equal(p.sent(readCmd).at(-1).heldTo, 3)
    p.state.gone = true
    await assert.rejects(p.api.rooms.read(ask()), /not_member/)
    assert.deepEqual(p.ledgerCalls().at(-1), ['ledger_screen_leave', { room: ROOM }])
  })
}

test('開起來就跑每天整理與撤銷清除，手機和電腦同一段；好友歷史補上是誰的', () => {
  const src = f => fs.readFileSync(new URL(`../../src-tauri/src/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(src('lib/setup.rs'), /\n    }\n    if let \(Some\(r\), true\) = \([^\n]*shot\.is_none\(\)\) \{\n\s*tauri::async_runtime::spawn\(ledger_screen_cmds::keep_ledger\(r\)\);/)
  assert.match(src('lib/relay_ui_cmds.rs'), /Ok\(crate::ledger_screen::with_reader_key\(answer, token\.as_deref\(\)\)\)/)
  assert.match(src('lib/ledger_screen_cmds.rs'), /async fn keep_ledger[\s\S]*?tidy_daily\([\s\S]*?wipe_if_removed\(/)
})

test('電腦讀群組把帳本有到第幾號交給後台；存的時候帶著登入有沒有變的檢查；沒登入回空的', () => {
  const src = f => fs.readFileSync(new URL(`../../src-tauri/src/lib/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(src('relay_cmds.rs'), /fn relay_room_read\([^)]*held_to: Option<u64>\)[^{]*\{[^}]*\.room_read_as\([^\n]*\bmark, held_to, token/)
  const cmds = src('ledger_screen_cmds.rs')
  assert.match(cmds, /let still_in = auth\.login_watch\(\);\n\s*let token = account::signing_token\(auth\)\.await;/, '先記下登入，再拿憑證')
  assert.match(cmds, /act\(screen_book\(\), &still_in, &me\)/)
  assert.match(cmds, /\|book, still_in, me\| book\.take\(still_in, me, /)
  assert.match(cmds, /\|book, still_in, me\| book\.land\(still_in, me, /)
  assert.match(cmds, /let Some\(me\) = person_of\(token\.as_deref\(\)\) else \{\n\s*return Ok\(json!\(\{ "ok": true, "messages": \[\], "missing": \[\], "kept": false \}\)\);/)
})

test('帳本的四個指令，手機和電腦都登記了', () => {
  const lib = fs.readFileSync(new URL('../../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  const known = phoneCommands()
  for (const c of ['read', 'take', 'land', 'leave']) {
    assert.ok(known.includes(`ledger_screen_${c}`), c)
    assert.equal(lib.split(`ledger_screen_cmds::ledger_screen_${c},`).length, 3, `${c} 兩份指令清單各一次`)
  }
})
