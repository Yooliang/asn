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
  assert.match(INVITE_HELD_TEXT, /回到名單/)
  assert.match(read('ui/lib/core/tauri.mjs'), /invitePeek: \(\) => call\('invite_peek'\)/)
  assert.match(read('src-tauri/src/lib/relay_cmds.rs'), /fn invite_peek[\s\S]*?g\.clone\(\)/)
  assert.doesNotMatch(read('src-tauri/src/lib/relay_cmds.rs').match(/fn invite_peek[\s\S]*?\n}/)[0], /take\(\)/, '只讀查詢不可清掉外殼那一份')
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

test('#3995 新手機登入後行程重開：外殼落盤那一份還在，名單取走即清、登入頁只讀不刪', () => {
  const relay = read('src-tauri/src/lib/relay_cmds.rs')
  const link = read('src-tauri/src/mailroom/invite_link.rs')
  assert.match(relay, /fn deliver_invite[\s\S]*?save_pending\(dir, &code/, '收到邀請就落盤，不只放記憶體')
  assert.match(relay, /fn invite_pending[\s\S]*?take_pending\(dir/, '名單取走落盤那一份')
  assert.match(relay, /fn invite_peek[\s\S]*?peek_pending\(dir/, '登入頁只讀查詢落盤那一份')
  assert.match(link, /PENDING_FILE: &str = "invite-pending\.txt"/)
  assert.match(link, /SECRET_SETTINGS/, '邀請碼落盤用私有權限')
  assert.match(link, /待加入邀請落盤_3995/, '落盤、只讀、取走、過期有 Rust 行為測試守')
  const pendingDirFn = relay.match(/fn pending_dir[\s\S]*?\n}/)[0]
  assert.match(pendingDirFn, /app\.shot\.is_none\(\)\.then_some\(app\.data_dir\.as_path\(\)\)/, '截圖模式不讀不寫落盤那一份，舊檔不污染截圖')
  const pendingFn = relay.match(/fn invite_pending[\s\S]*?\n}/)[0]
  assert.match(pendingFn, /let on_disk = pending_dir\(&app\)\.and_then\(\|dir\| invite_link::take_pending\(dir, heartbeat::now_ms\(\)\)\);/, '記憶體有也要急切取走落盤那一份')
  assert.match(pendingFn, /in_memory\.or\(on_disk\)/)
  assert.doesNotMatch(pendingFn, /or_else/, '取走不可改成懶取，落盤那一份會留著重開加入框')
  assert.ok(pendingFn.indexOf('.lock()') < pendingFn.indexOf('take_pending'), '取走全程持有同一把鎖，記憶體與落盤不被送達插隊')
  const peekFn = relay.match(/fn invite_peek[\s\S]*?\n}/)[0]
  assert.ok(peekFn.indexOf('.lock()') < peekFn.indexOf('peek_pending'), '只讀查詢全程持有同一把鎖')
  const deliverFn = relay.match(/fn deliver_invite[\s\S]*?\n}/)[0]
  assert.ok(deliverFn.indexOf('.lock()') < deliverFn.indexOf('save_pending'), '送達先拿鎖再落盤')
  assert.ok(deliverFn.indexOf('save_pending') < deliverFn.indexOf('drop(guard)'), '落盤做完才放鎖，記憶體與落盤兩步不被取走插隊')
  assert.match(deliverFn, /邀請暫存還沒就緒/, '暫存狀態拿不到要寫 log，不靜默')
  assert.match(deliverFn, /邀請落盤還沒就緒/, '落盤狀態拿不到要寫 log，不靜默')
  assert.match(link, /ErrorKind::NotFound/, '沒有落盤檔直接回空，其餘讀取失敗才清檔寫 log')
  assert.match(link, /at <= now_ms/, '落盤時間在未來視為壞內容')
  assert.match(link, /讀不到待加入邀請檔/, '讀取失敗寫 log，不靜默')
  assert.match(link, /未來時間與非utf8清掉/, '未來時間與非 UTF-8 有 Rust 行為測試守')
})
