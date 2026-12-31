import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reactive, rig, settle, usageRig } from '../helpers/narrow-sheet-rig.mjs'

const { useNarrowAsks } = await import('../../ui/pages/list/use-narrow-asks.mjs')
const { useAddPick } = await import('../../ui/pages/list/use-add-pick.mjs')
const { usePlusMenu } = await import('../../ui/pages/list/use-plus-menu.mjs')
const { useQuotaWall } = await import('../../ui/pages/list/use-quota-wall.mjs')

const drain = async t => { for (let i = 0; i < 3; i++) { await settle(); t.flush() } await settle() }
const chat = t => {
  const r = usageRig()
  t.after(r.end)
  return { ...r, base: r.depth() }
}

test('#8304 「⋯」選單剛收起、返回記錄還沒退完就再按：退完自動開，返回鍵只收這個選單', async t => {
  const r = chat(t)
  r.api.openOps()
  await settle()
  r.api.closeOps()
  await settle()
  assert.deepEqual([r.api.opsOpen.value, r.nav.sheet, r.pending()], [false, 'ops', 1], '選單看不見了，記錄還在退')
  r.api.openOps()
  assert.equal(r.api.opsOpen.value, false)
  await drain(r)
  assert.deepEqual([r.api.opsOpen.value, r.nav.sheet, r.depth(), r.records('ops')], [true, 'ops', r.base + 1, 1])
  r.press()
  await settle()
  assert.deepEqual([r.api.opsOpen.value, r.nav.sheet, r.depth(), r.env.column], [false, '', r.base, 'chat'])
})

test('#8304 等的時候連按：只開一次、只多一筆記錄', async t => {
  const r = chat(t)
  r.api.openOps()
  await settle()
  r.api.closeOps()
  await settle()
  r.api.openOps()
  r.api.openOps()
  r.api.openOps()
  await drain(r)
  assert.deepEqual([r.api.opsOpen.value, r.depth(), r.records('ops')], [true, r.base + 1, 1])
  r.api.closeOps()
  await drain(r)
  assert.deepEqual([r.api.opsOpen.value, r.depth(), r.records('ops')], [false, r.base, 0], '收起後不會自己再彈出來')
})

for (const [name, open, close, on] of [
  ['「⋯」選單', 'openOps', 'closeOps', 'opsOpen'],
  ['離線名單', 'toggleOffline', 'toggleOffline', 'offlineOpen'],
]) {
  test(`#8304 等的時候換到別的對話：不替新的那位開${name}`, async t => {
    const r = chat(t)
    r.api[open]()
    await settle()
    r.api[close]()
    await settle()
    r.api[open]()
    r.ui.active = 'P/other'
    await drain(r)
    assert.deepEqual([r.api[on].value, r.nav.sheet, r.depth()], [false, '', r.base])
  })
}

test('#8304 別的抽屜真的開著：照舊不開，收起別的之後也不會補開', async t => {
  const r = chat(t)
  r.api.openUsage()
  await settle()
  r.api.toggleOffline()
  await drain(r)
  assert.deepEqual([r.api.usageOpen.value, r.api.offlineOpen.value, r.nav.sheet], [true, false, 'usage'])
  r.api.closeUsage()
  await drain(r)
  assert.deepEqual([r.api.usageOpen.value, r.api.offlineOpen.value, r.nav.sheet, r.depth()], [false, false, '', r.base])
})

test('#8304 剛收起的是另一個抽屜：馬上按「⋯」也開得起來', async t => {
  const r = chat(t)
  r.api.openUsage()
  await settle()
  r.api.closeUsage()
  await settle()
  assert.equal(r.nav.sheet, 'usage')
  r.api.openOps()
  await drain(r)
  assert.deepEqual([r.api.opsOpen.value, r.nav.sheet, r.depth()], [true, 'ops', r.base + 1])
})

const list = t => {
  const r = rig({ column: 'list' })
  t.after(r.end)
  return r
}
const asksRig = r => {
  const never = () => new Promise(() => {})
  const asks = useNarrowAsks({ reactive, enabled: () => false, drawerEnabled: () => true, askApi: {}, accountAuth: { start: never }, verifyApi: { status: never }, notify() {}, signedIn: () => true, visible: () => true, deviceName: n => n, bellTaps: [], sheetNav: r.sheetNav, setIntervalFn() {} })
  return { open: () => asks.openRelogin({ node: 'n1', route: 'legacy' }), close: () => asks.reloginDrawer.dismiss(), on: () => asks.reloginDrawer.state.active }
}
const SIBLINGS = [
  ['用量抽屜', 'usage', t => { const r = chat(t); return { r, open: r.api.openUsage, close: r.api.closeUsage, on: () => r.api.usageOpen.value } }],
  ['群組離線名單', 'offline', t => { const r = chat(t); return { r, open: r.api.toggleOffline, close: r.api.toggleOffline, on: () => r.api.offlineOpen.value } }],
  ['連結清單', 'linkpick', t => { const r = chat(t); Object.assign(r.paneState, { keyRowShown: true, urlRow: { kind: 'many', items: [] } }); return { r, open: r.api.openUrls, close: r.api.closeUrls, on: () => r.api.urlsOpen.value } }],
  ['「＋」選單', 'plus', t => { const r = list(t); const p = usePlusMenu(r.sheetNav, () => {}); return { r, open: p.toggle, close: p.toggle, on: () => p.open } }],
  ['加夥伴的抽屜', 'add-pick', t => { const r = list(t); const p = useAddPick(r.sheetNav); return { r, open: () => p.open('claude'), close: p.close, on: () => p.st.vendor !== '' } }],
  ['額度用完的抽屜', 'quota-wall', t => { const r = list(t); const p = useQuotaWall(r.sheetNav); return { r, open: () => p.open('k'), close: p.close, on: () => p.st.key !== '' } }],
  ['重新登入的抽屜', 'relogin', t => { const r = list(t); return { r, ...asksRig(r) } }],
]
for (const [name, record, make] of SIBLINGS) {
  test(`#8304 ${name}：剛收起就再按，也開得起來，只有一筆記錄`, async t => {
    const { r, open, close, on } = make(t)
    const base = r.depth()
    await settle()
    open()
    await settle()
    assert.deepEqual([on(), r.nav.sheet], [true, record])
    close()
    await settle()
    assert.deepEqual([on(), r.nav.sheet], [false, record])
    open()
    await drain(r)
    assert.deepEqual([on(), r.nav.sheet, r.depth(), r.records(record)], [true, record, base + 1, 1])
    r.press()
    await settle()
    assert.deepEqual([on(), r.nav.sheet, r.depth()], [false, '', base])
  })
}
