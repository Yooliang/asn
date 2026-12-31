import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'
import { jsSource } from '../helpers/js-module.mjs'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
for (const k of ['setInterval', 'setTimeout']) {
  const real = globalThis[k]
  globalThis[k] = (...a) => { const t = real(...a); t.unref?.(); return t }
}
for (const k of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'SVGElement']) Object.defineProperty(globalThis, k, { value: k === 'window' ? win : win[k], configurable: true, writable: true })
globalThis.Vue = Vue
const broken = new Map()
let members = []
let listCalls = 0
const invoke = async cmd => {
  if (cmd === 'relay_list') listCalls++
  if (broken.has(cmd)) { const b = broken.get(cmd); if (b instanceof Promise) await b; throw new Error(typeof b === 'string' ? b : 'io') }
  if (cmd === 'relay_list') return { members }
  if (cmd === 'relay_inbox') return { messages: [] }
  return cmd === 'startup_info' ? { node: 'self', version: 'test' } : null
}
globalThis.__TAURI__ = win.__TAURI__ = { core: { invoke } }

const roster = await import('../../ui/pages/list/core-roster.mjs')
const { core, conn } = roster
const { AsnStatus } = await import('../../ui/lib/core/ui-kit.mjs')
const { ROSTER_LOAD_FAIL_TEXT, rosterUnreadText } = await import('../../ui/lib/account/relogin-bar.mjs')
const { chatTabHint } = await import('../../ui/lib/roster/narrow-chat-tab.mjs')
const { LOADING_CHAT_TEXT } = await import('../../ui/lib/mobile/mobile-ops.mjs')
const { FIRST_LIST_RETRY_MS, createCoreTimers } = await import('../../ui/lib/core/core-timers.mjs')

const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const emptyBlock = rows => {
  const end = html.indexOf('\n', html.indexOf(`<div class="empty-list" v-else-if="!${rows}.length`))
  const from = html.lastIndexOf(`<new-guide-card`, end)
  return html.slice(html.indexOf('\n', from) + 1, end).replace('v-else-if', 'v-if')
}
const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise(r => setImmediate(r)); await Vue.nextTick() } }

function mount(q = '') {
  const box = win.document.createElement('div')
  const app = Vue.createApp({
    components: { 'asn-status': AsnStatus },
    setup: () => ({ ...roster, shown: [], partnerGroups: [], chatRowsPinned: [], query: q, chatQuery: q, emptyText: '這一頁目前沒有視窗。' }),
    template: `<div><section class="p">${emptyBlock('shown')}</section><section class="c">${emptyBlock('chatRowsPinned')}</section></div>`,
  })
  app.mount(box)
  return { p: box.querySelector('.p'), c: box.querySelector('.c'), done: () => app.unmount() }
}

test('#7112 只有名單讀不到、收信正常：夥伴與對話兩頁都寫讀不到的原因，按重試讀到之後收掉', async () => {
  broken.set('relay_list', 'HTTP 500')
  await core.refreshRoster()
  await core.pull('startup')
  assert.equal(conn.value, 'on', '收信成功把連線狀態蓋回來了')
  const v = mount()
  const search = mount('雯')
  try {
    const line = rosterUnreadText('後台暫時出錯')
    for (const box of [v.p, v.c]) {
      assert.ok(box.querySelector('.k-unreadable')?.textContent.includes(line), box.textContent)
      assert.ok(!/沒有視窗|還沒有對話/.test(box.textContent))
    }
    assert.ok(!search.p.querySelector('.asn-status') && !search.c.querySelector('.asn-status'), '搜尋時寫的是找不到，不搶那句')

    let release
    broken.set('relay_list', new Promise(r => { release = r }))
    const n = listCalls
    const btn = () => v.p.querySelector('.asn-status-retry')
    btn().dispatchEvent(new win.MouseEvent('click', { bubbles: true }))
    await settle()
    assert.ok(v.p.querySelector('.k-busy'), '重讀的時候寫正在讀取')
    void roster.rosterRetry()
    assert.equal(listCalls, n + 1, '讀取中再按不會多讀一次')
    release()
    await settle()
    assert.ok(v.p.querySelector('.k-unreadable'), '這次還是沒讀到：留在原位，可以再按')

    broken.delete('relay_list')
    btn().dispatchEvent(new win.MouseEvent('click', { bubbles: true }))
    await settle()
    assert.equal(roster.rosterMiss.value, '')
    assert.ok(v.p.textContent.includes('這一頁目前沒有視窗。') && v.c.textContent.includes('還沒有對話'), '真的沒有夥伴時照原本的字')
  } finally { v.done(); search.done() }
})

test('#7112 全部都連不上：維持原本「連不上 ASN」那句，不寫讀不到夥伴名單', async () => {
  core.rosterLoaded = false
  broken.set('relay_list', 'network'); broken.set('relay_inbox', 'network')
  await core.refreshRoster()
  await core.pull('poll')
  assert.equal(conn.value, 'off')
  assert.equal(roster.rosterMiss.value, '')
  broken.clear()
})

test('#7112 窄版對話頁還原上次對話時，名單讀不到寫原因，不會一直停在正在打開', () => {
  const hint = o => chatTabHint({ last: 'n/p_00000000000000000001', rosterReady: false, offline: false, rooms: { loaded: true, err: '' }, ...o })
  assert.equal(hint({ miss: '讀不到夥伴名單：後台暫時出錯。' }), '讀不到夥伴名單：後台暫時出錯。')
  assert.equal(hint({ offline: true }), ROSTER_LOAD_FAIL_TEXT)
  assert.equal(hint({ last: 'room:g1', miss: '讀不到夥伴名單。', rooms: { loaded: false, err: '' } }), LOADING_CHAT_TEXT, '還原的是群組對話，不說夥伴名單讀不到')
  assert.match(jsSource('ui/pages/list/use-devices-voice.mjs'), /chatTabHint\(\{[^}]*miss: rosterMiss\.value/, '名單頁有把原因交給對話頁')
})

test('#7112 名單還沒讀到過：失敗後 10、20、40 秒就重讀，讀到之後回到每分鐘一次', async () => {
  let t = 1_000_000, fails = 1
  const at = []
  const timers = []
  const real = globalThis.setInterval
  globalThis.setInterval = (f, ms) => { timers.push({ f, ms }); return timers.length }
  const start = t
  const c = createCoreTimers({ refreshList: async () => { at.push((t - start) / 1000); if (fails) fails = at.length < 5 ? fails + 1 : 0 }, pullInbox: async () => {}, syncReads: async () => {}, readsDue: () => false, failing: () => false, firstListFails: () => fails, now: () => t, rosterMs: 60_000, pollMs: 120_000 })
  try { c.start(60_000, 120_000) } finally { globalThis.setInterval = real }
  c.list.mark()
  for (let i = 0; i < 40; i++) { t += FIRST_LIST_RETRY_MS; timers[0].f(); await settle() }
  assert.deepEqual(at.slice(0, 6), [10, 30, 70, 130, 190, 250])
  c.stop()
})

test('#7112 核心把「還沒讀到過的失敗次數」接給計時器，讀到過就不再加快', async () => {
  const { AsnCore } = await import('../../ui/lib/core/core.mjs')
  let ok = false
  let t = 1_000_000
  let calls = 0
  const store = { load: async () => null, save: async () => {} }
  const core2 = new AsnCore({ transport: { list: async () => { calls++; if (!ok) throw new Error('HTTP 500'); return { members: [] } }, inbox: async () => ({ messages: [] }) }, store, selfNode: 'self', windowName: 'w', now: () => t })
  await core2.refreshRoster()
  const tick = async ms => { t += ms; await core2.paced.list.tick() }
  await tick(10_000)
  assert.equal(calls, 2, '第一次沒讀到，10 秒後就重讀')
  ok = true
  await tick(20_000)
  assert.equal(calls, 3)
  ok = false
  await tick(60_000)
  await tick(40_000)
  assert.equal(calls, 4, '讀到過之後失敗，照原本的間隔')
})
