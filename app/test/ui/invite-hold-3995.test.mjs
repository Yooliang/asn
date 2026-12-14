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
  assert.deepEqual(t.taken, [1], '直接開框也要取走外殼那一份，重載才不會再開一次')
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

test('手機與電腦接線：都用暫存出口；手機監看畫面、登入頁顯示提示', () => {
  const desk = read('ui/pages/list/chat-open.mjs')
  assert.match(desk, /createInviteHold\(\{\s*\n\s*reactive, isMain: \(\) => true,/)
  assert.match(desk, /takePending: \(\) => linkApi\.invitePending\(\)/)
  assert.match(desk, /const onInviteCode = inviteHold\.receive/)
  const src = read('ui/pages/m/use-chats.mjs')
  assert.match(src, /createInviteHold\(/)
  assert.match(src, /watch\(screen, \(\) => inviteHold\.settle\(\)\)/)
  assert.match(src, /const onInviteCode = inviteHold\.receive/)
  assert.doesNotMatch(src, /screen\.value === 'main'\) groupFlow\.openJoin/)
  assert.match(read('ui/pages/m/m.html'), /v-if="inviteHeld"[^>]*>\{\{ INVITE_HELD_TEXT \}\}/)
  assert.match(INVITE_HELD_TEXT, /回到名單/)
  assert.ok(src.includes('if (core) watchInvite(core.hub, onInviteCode)') && src.indexOf('if (core) watchInvite') < src.indexOf("if (screen.value === 'main')"), '未登入 core 為 null 不可直接訂閱，登入頁要掛得上')
  assert.ok(src.indexOf('mobileStateApi.invitePeek().then(onInviteCode)') > src.indexOf("if (screen.value === 'main')"), '非名單畫面只讀查詢邀請碼、不取走')
  assert.equal(src.match(/mobileStateApi\.invitePending\(\)\.then/g).length, 1, '取走只在名單畫面那一處')
  assert.match(read('ui/lib/core/tauri.mjs'), /invitePeek: \(\) => call\('invite_peek'\)/)
  assert.match(read('src-tauri/src/lib/relay_cmds.rs'), /fn invite_peek[\s\S]*?g\.clone\(\)/)
  assert.doesNotMatch(read('src-tauri/src/lib/relay_cmds.rs').match(/fn invite_peek[\s\S]*?\n}/)[0], /take\(\)/, '只讀查詢不可清掉外殼那一份')
  assert.equal(read('ui/pages/m/m.html').match(/v-if="inviteHeld"/g).length, 3, '登入、引導、無法啟動三個畫面都要顯示提示')
})

test('冷啟動停在引導、重載後回名單：只讀查詢不取走，邀請不遺失', async () => {
  let shell = CODE
  const peek = async () => shell
  const take = async () => { const c = shell; shell = null; return c }
  const first = await setup({ startScreen: 'onboard' })
  first.hold.receive(await peek())
  assert.equal(first.hold.st.held, true, '引導畫面先亮提示')
  assert.equal(shell, CODE, '只讀查詢後外殼那一份還在，重載不會遺失')
  const reloaded = await setup({ startScreen: 'main' })
  reloaded.hold.receive(await take())
  assert.equal(reloaded.flow.state.view, 'join'); assert.equal(reloaded.flow.state.input, CODE)
  assert.equal(shell, null, '名單取走後外殼清掉，不會重開一次')
})
