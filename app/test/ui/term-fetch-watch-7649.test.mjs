import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { TERM_FETCH_READ_MS, shownSettingCat, watchTermFetch } from '../../ui/lib/term/term-fetch-watch.mjs'

const rig = async (first, fn, isOpen = page => page.open) => {
  const waits = [], seen = { reads: 0 }
  let state, page, answer = async () => {}
  const m = mountComponent({
    setup() {
      const { reactive, watch, onBeforeUnmount } = globalThis.Vue
      state = reactive({ termFetch: first })
      page = reactive({ open: false })
      watchTermFetch({ watch, onBeforeUnmount, state, open: () => isOpen(page), read: async () => { seen.reads++; await answer() }, wait: (f, ms) => waits.push({ f, ms, on: true }), stopWait: id => { if (id) waits[id - 1].on = false } })
      return () => null
    },
  })
  const live = () => waits.filter(w => w.on)
  const fire = async () => { const w = live()[0]; w.on = false; await w.f(); await m.nextTick() }
  try { await fn({ m, state, page, live, fire, seen, says: f => { answer = f } }) } finally { m.unmount() }
}

test('正在下載終端程式時每 5 秒重讀一次，失敗或裝好就停；之後按重試又接著讀', () => rig('fetching', async ({ m, state, live, fire, seen, says }) => {
  assert.deepEqual(live().map(w => w.ms), [TERM_FETCH_READ_MS])
  await fire()
  assert.equal(seen.reads, 1)
  assert.equal(live().length, 1, '還在下載就接著等')
  says(async () => { state.termFetch = 'failed' })
  await fire()
  assert.equal(live().length, 0)
  state.termFetch = 'fetching'
  await m.nextTick()
  assert.equal(live().length, 1)
}))

test('沒有在下載就不讀；畫面關掉後，讀到一半的那次也不再接著等', () => rig('', async ({ m, state, live, fire, seen, says }) => {
  assert.equal(live().length, 0)
  state.termFetch = 'fetching'
  await m.nextTick()
  says(async () => m.unmount())
  await fire()
  assert.equal(seen.reads, 1)
  assert.equal(live().length, 0)
}))

test('打開「視窗與系統匣」先讀一次；上次失敗的話，開著那頁期間接著讀，離開就停', () => rig('failed', async ({ m, page, live, seen }) => {
  assert.equal(live().length, 0)
  page.open = true
  await m.nextTick()
  assert.equal(seen.reads, 1)
  assert.equal(live().length, 1)
  page.open = false
  await m.nextTick()
  assert.equal(live().length, 0)
  assert.equal(seen.reads, 1)
}))

const TAB = 'panel:setting'
const merged = { mode: 'merged', panelWins: [], paneOnly: '', view: 'chat', active: TAB, tabId: TAB, cat: 'window', narrowPanel: null }

test('寬版：切到別的分頁或關掉設定分頁就停，再回到同一類會重讀，不用先點別的類別', () => rig('failed', async ({ m, page, live, seen }) => {
  Object.assign(page, merged)
  await m.nextTick()
  assert.equal(seen.reads, 1)
  assert.equal(live().length, 1)
  page.active = 'chat:a'
  await m.nextTick()
  assert.equal(live().length, 0, '離開後不再每 5 秒讀')
  assert.equal(page.cat, 'window', '上次看的類別還記著')
  page.active = TAB
  await m.nextTick()
  assert.equal(seen.reads, 2, '回來就重讀')
}, page => page.mode !== undefined && shownSettingCat(page) === 'window'))

test('設定頁開著哪一類：分開視窗看設定視窗在不在，窄版看窄版那頁', () => {
  assert.equal(shownSettingCat(merged), 'window')
  assert.equal(shownSettingCat({ ...merged, view: 'home' }), '')
  assert.equal(shownSettingCat({ ...merged, mode: 'split', active: '', panelWins: ['setting'] }), 'window')
  assert.equal(shownSettingCat({ ...merged, mode: 'split', active: TAB, panelWins: ['guide'] }), '')
  assert.equal(shownSettingCat({ ...merged, paneOnly: 'list', narrowPanel: { catKey: 'window' }, cat: '' }), 'window')
  assert.equal(shownSettingCat({ ...merged, paneOnly: 'chat' }), '')
})

test('接線：名單頁掛上重讀，寬版、窄版的「視窗與系統匣」都算；本人正在改設定時不蓋掉', () => {
  const src = jsSource('ui/pages/list/list.js')
  assert.ok(src.includes("const shownCat = computed(() => normalizeCatKey(shownSettingCat({ mode: ui.mode, panelWins: sess.panelWins, paneOnly: paneOnly.value, view: view.value, active: ui.active, tabId: panelTabId('setting'), cat: ui.panel.setting, narrowPanel: narrowSet.panel })))"))
  assert.ok(src.includes("watchTermFetch({ watch, onBeforeUnmount, state: bridge, open: () => shownCat.value === 'window', read: readBridge })"))
  assert.match(src, /import \{[^}]*\bonBeforeUnmount\b[^}]*\} from '\.\/boot\.mjs'/)
  assert.match(src, /if \(!caps\.bridge \|\| bridge\.busy\) return\n\s*try \{ const now = await bridgeApi\.status\(\); if \(!bridge\.busy && still\(\)\) applyBridgeStatus\(now, /)
})
