import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { scopeToBody } from '../helpers/sheet-pull.mjs'
import { reactive, rig, settle } from '../helpers/narrow-sheet-rig.mjs'
import { createReloginDrawer } from '../../ui/lib/account/relogin-drawer.mjs'
import { AsnReloginDrawer } from '../../ui/parts/relogin-drawer.mjs'

const { afterSheetRecord, bindSheetBack } = await import('../../ui/lib/mobile/sheet-back.mjs')
after(() => { delete globalThis.history })

const useHistory = history => Object.defineProperty(globalThis, 'history', { value: history, configurable: true, writable: true })

function makeRig() {
  const t = rig()
  t.back.enter()
  const h = globalThis.history
  let backs = 0; const back0 = h.back.bind(h)
  h.back = () => { backs++; back0() }
  let held = false; const waiters = []
  const gate = t.sheetNav.gate
  const fourthNav = { busy: () => held || gate.busy(), whenSettled: () => (held ? new Promise(r => waiters.push(r)) : gate.whenSettled()) }
  return {
    ...t, fourthNav, backs: () => backs, inChat: () => t.env.column === 'chat',
    hold: () => { held = true }, release: () => { held = false; for (const f of waiters.splice(0)) f() },
  }
}

function bindFake() {
  const R = makeRig()
  const drawer = reactive({ active: false })
  const seen = { onBack: 0, pushed: [] }
  const sheet = bindSheetBack({
    record: 'relogin', nav: R.nav, gate: R.fourthNav, isOpen: () => drawer.active,
    push: record => { seen.pushed.push(record); R.sheetNav.push(record) },
    onBack: () => { seen.onBack++; drawer.active = false },
  })
  const openDrawer = () => { if (!sheet.open()) return false; drawer.active = true; return true }
  return { R, drawer, seen, openDrawer }
}

test('#1763 R3 開抽屜多一筆記錄；已經有抽屜開著就不開第二個', async () => {
  const { R, seen, openDrawer } = bindFake()
  assert.equal(openDrawer(), true)
  await settle()
  assert.deepEqual([R.nav.sheet, R.depth(), seen.pushed], ['relogin', 2, ['relogin']])
  assert.equal(openDrawer(), false)
  await settle()
  assert.deepEqual([R.depth(), seen.pushed.length, R.backs()], [2, 1, 0])
})

test('#1763 R3 系統返回鍵退掉那一筆：叫 onBack 收抽屜，不再多退一筆', async () => {
  const { R, drawer, seen, openDrawer } = bindFake()
  openDrawer(); await settle()
  R.press(); await settle()
  assert.deepEqual([R.nav.sheet, R.inChat(), R.depth(), drawer.active, seen.onBack, R.backs()], ['', true, 1, false, 1, 1])
})

test('#1763 R3 抽屜自己關掉：把那一筆退掉，人留在對話裡', async () => {
  const { R, drawer, openDrawer } = bindFake()
  openDrawer(); await settle()
  drawer.active = false; await settle()
  assert.equal(R.backs(), 1)
  R.flush(); await settle()
  assert.deepEqual([R.nav.sheet, R.inChat(), R.depth()], ['', true, 1])
})

test('#1763 R3 記錄還沒退完、抽屜又開又關：只退一筆', async () => {
  const { R, drawer, openDrawer } = bindFake()
  openDrawer(); await settle()
  drawer.active = false; await settle()
  drawer.active = true; await settle()
  drawer.active = false; await settle()
  assert.equal(R.backs(), 1)
  R.flush(); await settle()
  assert.deepEqual([R.nav.sheet, R.depth()], ['', 1])
})

test('#1763 R3 抽屜關掉時導覽正忙：忙完補退，不留沒有畫面的記錄', async () => {
  const { R, drawer, openDrawer } = bindFake()
  openDrawer(); await settle()
  R.hold(); drawer.active = false; await settle()
  assert.equal(R.backs(), 0, '忙的時候不退')
  R.release(); await settle()
  assert.equal(R.backs(), 1)
  R.flush(); await settle()
  assert.deepEqual([R.nav.sheet, R.depth()], ['', 1])
})

test('#1763 R3 不依賴手機頁的導覽：自己的 { sheet } 狀態加一個只有 busy／whenSettled 的閘就能用', async () => {
  const nav = reactive({ sheet: '' }), drawer = reactive({ active: false })
  let records = 0, closed = 0
  useHistory({ back: () => { records--; nav.sheet = '' } })
  const sheet = bindSheetBack({
    record: 'relogin', nav, gate: { busy: () => false, whenSettled: async () => {} },
    push: record => { records++; nav.sheet = record }, isOpen: () => drawer.active, onBack: () => { closed++; drawer.active = false },
  })
  assert.equal(sheet.open(), true); drawer.active = true; await settle()
  drawer.active = false; await settle()
  assert.deepEqual([records, nav.sheet, closed], [0, '', 1])
  assert.equal(sheet.open(), true); drawer.active = true; await settle()
  history.back(); await settle()
  assert.deepEqual([records, drawer.active, closed], [0, false, 2])
})

async function mountRelogin() {
  const R = makeRig()
  const requests = []
  const flow = createReloginDrawer({
    setupApi: { remoteRequest: async (node, relogin) => { requests.push([node, relogin]); return { already: false } }, remoteStatus: async () => ({ nodes: [] }) },
    askApi: { secretPending: async () => ({ requests: [] }), secretReply: async () => {} },
    openPage: async () => '', readClipboard: async () => '', notify: () => {}, reactive: reactive,
    setIntervalFn: () => 1, clearIntervalFn: () => {},
  })
  const sheet = bindSheetBack({ record: 'relogin', nav: R.nav, push: record => R.sheetNav.push(record), gate: R.fourthNav, isOpen: () => flow.state.active, onBack: () => flow.dismiss() })
  const m = scopeToBody(mountComponent(AsnReloginDrawer, { flow }))
  const openRelogin = () => { if (sheet.open()) void flow.open('H', '家用', 'someone@example.com') }
  return { R, flow, m, openRelogin, requests }
}

test('#1763 R3 真的重新登入流程接真的導覽：按取消＝抽屜收掉、那一筆記錄退掉', async () => {
  const { R, m, openRelogin, requests } = await mountRelogin()
  try {
    openRelogin(); await settle()
    assert.deepEqual([R.nav.sheet, R.depth(), requests], ['relogin', 2, [['H', true]]])
    await m.trigger(m.find('.m-rl-cancel'), 'click'); await settle()
    assert.equal(R.backs(), 1)
    R.flush(); await settle()
    assert.deepEqual([R.nav.sheet, R.inChat(), R.depth()], ['', true, 1])
    assertNoEl(m, '.m-ops', '抽屜收掉了')
  } finally { m.unmount() }
})

test('#1763 R3 真的重新登入流程接真的導覽：按系統返回鍵＝抽屜收掉、留在對話', async () => {
  const { R, flow, m, openRelogin } = await mountRelogin()
  try {
    openRelogin(); await settle()
    assert.ok(m.find('.m-ops > .m-ops-panel.m-rl'), '抽屜開著')
    R.press(); await settle()
    assert.deepEqual([flow.state.active, R.nav.sheet, R.inChat(), R.depth(), R.backs()], [false, '', true, 1, 1])
    assertNoEl(m, '.m-ops', '抽屜收掉了')
  } finally { m.unmount() }
})

test('afterSheetRecord：不是那一筆記錄（或沒有導覽）就立刻做，是那一筆就等它退完才做一次', async () => {
  const ran = []
  afterSheetRecord(null, 'ops', () => ran.push('no-nav'))
  afterSheetRecord(undefined, 'group', () => ran.push('no-nav-group'))
  const other = reactive({ sheet: 'usage' })
  afterSheetRecord(other, 'ops', () => ran.push('other'))
  assert.deepEqual(ran, ['no-nav', 'no-nav-group', 'other'])
  const ops = reactive({ sheet: 'ops' })
  afterSheetRecord(ops, 'ops', () => ran.push('ops'))
  await settle()
  assert.deepEqual(ran, ['no-nav', 'no-nav-group', 'other'], 'ops 那一筆還在，先不做')
  ops.sheet = 'partner-op'
  await settle()
  assert.deepEqual(ran.at(-1), 'ops')
  ops.sheet = ''
  await settle()
  assert.equal(ran.filter(x => x === 'ops').length, 1, '只做一次')
  const group = reactive({ sheet: 'group' })
  afterSheetRecord(group, 'group', () => ran.push('group'))
  await settle()
  assert.equal(ran.includes('group'), false, 'group 那一筆還在，先不做')
  group.sheet = ''
  await settle()
  assert.equal(ran.at(-1), 'group')
})

test('afterSheetRecord 是等記錄退完的唯一出口：ops 與 group 兩邊都走它，沒有各自的實作', () => {
  const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const narrowChat = read('../../ui/pages/list/use-narrow-chat.mjs')
  const chatOpen = read('../../ui/pages/list/chat-open.mjs')
  const claimBack = read('../../ui/pages/list/narrow-claim-back.mjs')
  const sheetBack = read('../../ui/lib/mobile/sheet-back.mjs')
  assert.match(narrowChat, /afterSheetRecord\(sheetNav\?\.nav, 'ops',/)
  assert.match(chatOpen, /afterSheetRecord\(narrowSheetNav, 'group',/)
  for (const src of [narrowChat, chatOpen, claimBack]) assert.doesNotMatch(src, /afterOpsRecord|afterGroupRecord/)
  assert.equal((sheetBack.match(/function afterSheetRecord/g) ?? []).length, 1)
})
