import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { reactive, ref, watch, nextTick } from 'vue'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'
import { watchInvite } from '../../ui/lib/notice/notice-events.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createInviteHold, INVITE_HELD_TEXT } from '../../ui/lib/rooms/invite-hold.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
const CODE = 'AbCdEf0123456789_-xyz'

async function setup({ startScreen = 'main', pending = Promise.resolve(CODE) } = {}) {
  const regs = []
  const listen = (evt, fn) => { regs.push({ evt, fn }); return Promise.resolve(() => {}) }
  const hub = createEventHub({ listen })
  const calls = [], logs = [], taken = []
  const invoke = async (cmd, args) => { calls.push([cmd, args]); return { code: CODE, kind: 'conversation', name: '財務小組' } }
  const flow = createGroupFlow({ api: createGroupApi(invoke), copy: async () => {}, openRoom: () => {}, refreshRooms: async () => {}, getFriends: () => [], getRoom: () => null, logOf: () => [], reactive })
  const screen = ref(startScreen)
  const hold = createInviteHold({
    reactive, isMain: () => screen.value === 'main', open: c => flow.openJoin(c),
    takePending: () => { taken.push(1); return pending }, log: m => logs.push(m),
  })
  watchInvite(hub, hold.receive)
  watch(screen, () => hold.settle())
  await hub.ready()
  const fire = code => { for (const r of regs) if (r.evt === 'asn:invite') r.fn(code) }
  return { screen, flow, hold, fire, calls, logs, taken }
}

test('開著 App、進登入頁時收到邀請：先暫存並留記錄，按「先不要，回名單」後開加入框', async () => {
  const t = await setup()
  t.screen.value = 'login'; await nextTick()
  t.fire(CODE)
  assert.equal(t.flow.state.view, '', '登入頁不開框')
  assert.equal(t.hold.st.held, true)
  assert.equal(t.logs.length, 1); assert.match(t.logs[0], /先暫存/)
  assert.ok(!t.logs[0].includes(CODE), '記錄不寫邀請碼本身')
  t.screen.value = 'main'; await nextTick()
  assert.equal(t.flow.state.view, 'join'); assert.equal(t.flow.state.input, CODE)
  assert.equal(t.hold.st.held, false)
  assert.deepEqual(t.taken, [1], '外殼暫存的那一份一併取走，免得重載又開一次')
  await new Promise(r => setImmediate(r))
  assert.equal(t.calls[0][1].action, 'group_invite_preview')
})

test('在名單上收到邀請：照舊馬上開框、不暫存', async () => {
  const t = await setup()
  t.fire(CODE)
  assert.equal(t.flow.state.view, 'join'); assert.equal(t.hold.st.held, false); assert.deepEqual(t.logs, [])
})

test('暫存期間又收到新的：以最後一個為準；回名單只開一次', async () => {
  const t = await setup()
  t.screen.value = 'login'; await nextTick()
  t.fire('first'); t.fire(CODE)
  t.screen.value = 'main'; await nextTick()
  assert.equal(t.flow.state.input, CODE)
  t.flow.close(); t.screen.value = 'login'; await nextTick(); t.screen.value = 'main'; await nextTick()
  assert.equal(t.flow.state.view, '', '開過就不再補開')
})

test('清外殼暫存失敗：加入框照開，原文寫進記錄', async () => {
  const t = await setup({ pending: Promise.reject(new Error('invoke 壞了')) })
  t.screen.value = 'login'; await nextTick(); t.fire(CODE)
  t.screen.value = 'main'; await nextTick(); await new Promise(r => setImmediate(r))
  assert.equal(t.flow.state.view, 'join')
  assert.ok(t.logs.some(l => l.includes('invoke 壞了')))
})

test('空的或不是字串的邀請碼不暫存', async () => {
  const t = await setup()
  t.screen.value = 'login'; await nextTick()
  t.fire(''); t.fire(null)
  assert.equal(t.hold.st.held, false)
})

test('手機接線：use-chats 用暫存出口並監看畫面；登入頁顯示提示', () => {
  const src = read('ui/pages/m/use-chats.mjs')
  assert.match(src, /createInviteHold\(/)
  assert.match(src, /watch\(screen, \(\) => inviteHold\.settle\(\)\)/)
  assert.match(src, /const onInviteCode = inviteHold\.receive/)
  assert.doesNotMatch(src, /screen\.value === 'main'\) groupFlow\.openJoin/)
  assert.match(read('ui/pages/m/m.html'), /v-if="inviteHeld"[^>]*>\{\{ INVITE_HELD_TEXT \}\}/)
  assert.match(INVITE_HELD_TEXT, /回到名單/)
})
