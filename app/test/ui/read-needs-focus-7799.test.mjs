import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { windowPortsFor } from '../../ui/shells/window-ports.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { NUDGE_TAG } from '../../ui/lib/chat/text.mjs'
import { memStore } from '../helpers.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const NAME = 'T-ASN'
const PID = 'p_' + '1'.repeat(20)
const mail = (n, body) => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, from_node: 'A', from_agent: '甲', from_partner_id: PID, body, to_agent: NAME, trust: 'member', created_at: new Date(Date.UTC(2026, 11, 8, 0, n)).toISOString() })

async function rig(seen) {
  const box = [], notes = []
  const members = [{ id: 'T', agents: [{ name: NAME, status: 'idle' }] }, { id: 'A', agents: [{ name: '甲', status: 'idle', partner_id: PID }] }]
  const transport = { list: async () => ({ members }), inbox: async () => ({ messages: box.splice(0) }), ack: async () => ({}) }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => seen.shown, isChatWatched: async () => seen.watched, pollMs: 60_000, rosterMs: 60_000 })
  await core.start()
  core.on('notify', n => notes.push(n))
  const get = async m => { box.push(m); await core.pull('bell'); return notes.at(-1).friend }
  return { core, notes, get }
}

test('對話開著、人在別的程式：跳提示、算未讀、不標已讀；回到那扇視窗才標', async () => {
  const seen = { shown: true, watched: false }
  const { core, notes, get } = await rig(seen)
  try {
    const f = await get(mail(1, '在嗎'))
    assert.equal(f.unread, 1)
    assert.deepEqual(notes.map(n => [n.kind, n.toast]), [['msg', true]])
    assert.deepEqual(core.readMarks, {}, '還沒回到那扇視窗，不能說讀到了')
    core.markRead(f.id)
    assert.equal(core.friends.get(f.id).unread, 0)
    assert.equal(Object.values(core.readMarks).length, 1)
  } finally { await core.stop() }
})

test('正在那段對話裡：不跳提示、當場已讀', async () => {
  const { core, notes, get } = await rig({ shown: true, watched: true })
  try {
    const f = await get(mail(1, '在嗎'))
    assert.equal(f.unread, 0)
    assert.deepEqual(notes.map(n => [n.kind, n.toast]), [['msg', false]])
    assert.equal(Object.values(core.readMarks).length, 1)
  } finally { await core.stop() }
})

test('對話開著、人在別的程式時收到震動：視窗照抖，也跳提示；沒開著就只跳提示', async () => {
  for (const [shown, watched, shake, toast] of [[true, false, true, true], [true, true, true, false], [false, false, false, true]]) {
    const { core, notes, get } = await rig({ shown, watched })
    try {
      await get(mail(1, NUDGE_TAG))
      assert.deepEqual(notes.map(n => [n.kind, n.shake, n.toast]), [['nudge', shake, toast]], `開著 ${shown}、在看 ${watched}`)
    } finally { await core.stop() }
  }
})

test('群組：開著、人在別的程式不標已讀；回到那扇視窗才標', async () => {
  const marks = []
  const invoke = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [{ id: 'g1', name: 'g1', last_seq: 3, mine: [{ member: '~u:u1', unread: 2 }], members: [{ key: '~u:u1', label: '我', member_kind: 'human', mine: true }] }] }
    if (cmd === 'relay_room_read') marks.push(args.mark)
    return { messages: [], last_seq: 3 }
  }
  const hub = createRoomHub({ invoke, groupApi: createGroupApi(invoke), selfNode: 'T', windowName: 'w', visible: async () => true, watched: async () => false })
  await hub.refresh()
  await hub.read('g1')
  assert.deepEqual(marks, [false])
  assert.equal(hub.rowOf('g1').unread, 2)
  await hub.read('g1', { mark: true })
  assert.deepEqual(marks, [false, true])
  assert.equal(hub.rowOf('g1').unread, 0)
})

test('網頁版在別的視窗打字時不算在看；手機只看 App 在不在前面', async () => {
  const at = (visibilityState, focused) => ({ visibilityState, hasFocus: () => focused })
  const seen = (caps, doc) => windowPortsFor(caps, doc).window.mainWatched()
  assert.equal(await seen(capsWeb, at('visible', true)), true)
  assert.equal(await seen(capsWeb, at('visible', false)), false)
  assert.equal(await seen(capsWeb, at('hidden', false)), false)
  assert.equal(await seen(capsAndroid, at('visible', false)), true)
  assert.equal(await seen(capsAndroid, at('hidden', false)), false)
})

test('接線守門：算不算讀了問「在不在看」，回到視窗時兩種模式、一對一和群組都補標', () => {
  const l = jsSource('ui/pages/list/list.js')
  assert.ok(l.includes('isChatWatched: chatWatchedId'))
  assert.ok(l.includes('watched: rid => chatWatchedId(roomChatId(rid))'))
  assert.ok(l.includes('chatWatchedId = chatSeenBy(() => windowApi.mainWatched(), id => windowApi.chatWatched(id))'), '整合問主視窗、分離問那段對話自己的視窗')
  assert.ok(l.includes("window.addEventListener('focus', readActive)"), '整合模式回到主視窗')
  assert.ok(l.includes("c.op === 'read') { readNow(c.id); "), '分離的對話視窗回到前面')
  assert.match(fs.readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8'), /import \{[^}]*\breadNow\b[^}]*\} from '\.\/core-roster\.mjs'/)
  assert.ok(/readNow = id => \{[^}]*core\.markRead\([^}]*hub\.read\(roomIdOf\(id\), \{ mark: true \}/s.test(l), '一對一和群組都標')
})
