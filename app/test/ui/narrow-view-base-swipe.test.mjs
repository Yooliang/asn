import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore, NARROW_VIEW_BASE, VIEW_BASE } from '../../ui/lib/core/core.mjs'
import { startFakeRelay, U, fid } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { lastIncomingAt, readKey, unreadAfter } from '../../ui/lib/chat/read-sync.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const NAME = 'T-ASN'
const FID = fid('W', 'W-政策')
const BASE = Date.parse('2026-10-20T00:00:00Z')
const row = n => ({ id: U(1000 + n), ids: [U(1000 + n)], dir: n % 2 ? 'me' : 'them', body: `第${n}則`, created_at: new Date(BASE + n * 60_000).toISOString(), reply_to: null, delivered_at: null, acked_at: null })
const roster = () => [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }], asn: [{ window_name: NAME, version: '0.1.35', status: 'online' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'p' }] },
]
const backend = all => async (node, agent, partnerId, before, limit) => {
  let rows = all
  if (before) rows = rows.filter(r => Date.parse(r.created_at) < Date.parse(before))
  return { messages: rows.slice(-(limit || 100)) }
}
async function withCore(history, fn) {
  const relay = await startFakeRelay({ node: 'T', members: roster() })
  const core = new AsnCore({ transport: { ...httpTransport(relay.url, NAME), history }, store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000, log: () => {} })
  await core.start()
  try { await fn(core) } finally { await core.stop().catch(() => {}); await relay.close() }
}

test('窄版對話窗只先畫最近 40 則；名單用的 viewOf 照舊 200，寬版不受影響', async () => {
  await withCore(backend(Array.from({ length: 100 }, (_, i) => row(i))), async core => {
    await core.syncHistory(FID, { force: true })
    assert.equal(NARROW_VIEW_BASE, 40)
    assert.equal(core.paneViewOf(FID).length, 100, '還沒設窄版：照舊顯示全部（上限 200）')
    const seen = []
    core.on('log', id => seen.push(id))
    core.setViewBase(NARROW_VIEW_BASE)
    assert.equal(core.paneViewOf(FID).length, 40)
    assert.equal(core.paneViewOf(FID).at(-1).text, '第99則')
    assert.equal(core.viewOf(FID).length, 100, '名單的摘要、活躍度還是看整批')
    assert.ok(seen.includes(FID), '換範圍要通知畫面重畫')
    seen.length = 0
    core.setViewBase(NARROW_VIEW_BASE)
    assert.deepEqual(seen, [], '範圍沒變不通知')
    core.setViewBase(VIEW_BASE)
    assert.equal(core.paneViewOf(FID).length, 100)
  })
})

test('窄版往上載入：先用手上已有的記錄，一次補 50，補完才向後台要', async () => {
  await withCore(backend(Array.from({ length: 140 }, (_, i) => row(i))), async core => {
    await core.syncHistory(FID, { force: true })
    core.setViewBase(NARROW_VIEW_BASE)
    assert.equal(core.logOf(FID).length, 100)
    assert.equal(core.paneViewOf(FID).length, 40)
    assert.deepEqual(await core.loadOlder(FID), { more: true, added: 50 })
    assert.equal(core.paneViewOf(FID).length, 90)
    assert.deepEqual(await core.loadOlder(FID), { more: true, added: 10 })
    assert.equal(core.paneViewOf(FID).length, 100)
    const r = await core.loadOlder(FID)
    assert.ok(r.added > 0, '手上的看完了就向後台要更早的')
    assert.equal(core.paneViewOf(FID).length, 100 + r.added)
  })
})

test('接線（靜態）：窄版才改範圍；對話窗的記錄走 paneViewOf，名單與摘要仍走 viewOf', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  assert.match(read('pages/list/list.js'), /watch\(paneOnly, only => core\.setViewBase\(only !== '' \? NARROW_VIEW_BASE : VIEW_BASE, deskAsk\.paneOf\(ui\.active\)\?\.holdOlder\(\) \? ui\.active : ''\), \{ immediate: true \}\)/)
  assert.match(read('pages/list/core-roster.mjs'), /const l = room \|\| id === NOTICE_ID \? wide : core\.paneViewOf\(id\)/, '群組與通知頁讀整批，只有一般對話窗縮')
  assert.match(read('pages/list/core-roster.mjs'), /wideLogs\[id\] = wide; emit\('asn:log', \{ id, log: \[\.\.\.wide, \.\.\.left\], unread: room && !hub\.st\.logs\[roomIdOf\(id\)\], \.\.\.jumpPost\.of\(id\) \}\)/, '分開模式的對話視窗與看大圖拿整批')
  assert.match(read('pages/list/list.html'), /:photo-log="wideLogs\[t\.id\]"/)
  assert.match(read('pages/list/core-roster.mjs'), /logOf: id => core\.viewOf\(id\) \?\? \[\]/)
  assert.match(read('pages/list/use-tabs-prefs.mjs'), /lastWordsAt\(core\.viewOf\(f\.id\) \?\? \[\]\)/)
})

const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const mk = (k, text, t, extra = {}) => ({ k, text, t, who: '甲', ...extra })

test('點引用：原訊息還在被收起來的舊訊息裡，先補出來再跳過去（補完停在目標、不跳回頂端）', async t => {
  const older = Array.from({ length: 60 }, (_, i) => mk('them', i === 5 ? '要找的原話' : `舊 ${i}`, 1000 + i))
  const recent = [mk('them', '近一', 5000), mk('me', '↩ 回覆 甲：要找的原話\n我的回覆', 5001)]
  const batches = [older.slice(10), older.slice(0, 10)]
  let asked = 0, state
  const m = mountComponent(ChatPane, V => (state = V.reactive({
    friend, log: recent, skin: 'aero', noBar: true, active: true, me: { nick: '我' },
    loadOlder: async () => { asked++; const b = batches.shift() ?? []; state.log = [...b, ...state.log]; return { more: batches.length > 0, added: b.length } },
  })))
  t.after(() => m.unmount())
  m.window.HTMLElement.prototype.scrollIntoView = () => {}
  assert.equal(m.findAll('.msgs .msg').length, 2)
  const quote = m.find('.msgs .quote')
  assert.ok(quote, '引用那一行有畫出來')
  assert.equal(asked, 0)
  await m.trigger(quote, 'click')
  const lit = () => m.findAll('.msgs .msg').some(e => e.querySelector('.m-body')?.textContent.trim() === '要找的原話' && e.classList.contains('flash'))
  for (const end = Date.now() + 5000; !lit() && Date.now() < end;) await new Promise(r => setTimeout(r, 10))
  assert.ok(lit(), '補到之後那一則亮起來')
  assert.equal(asked, 2, '第一批裡沒有目標（目標在更早的 10 則），再補一批就停')
  assert.equal(m.findAll('.msgs .msg').length, 62)
})

test('未讀比窄版範圍多：標已讀與未讀數都看整批記錄，不只看畫出來的 40 則', async () => {
  await withCore(backend(Array.from({ length: 100 }, (_, i) => row(i))), async core => {
    await core.syncHistory(FID, { force: true })
    core.setViewBase(NARROW_VIEW_BASE)
    const f = core.friends.get(FID)
    const full = core.logOf(FID)
    assert.equal(core.paneViewOf(FID).length, 40)
    const hiddenMark = full[10].t
    assert.ok(unreadAfter(full, hiddenMark) > unreadAfter(core.paneViewOf(FID), hiddenMark), '起點在沒畫出來的那段，未讀數要算整批')
    f.unread = 60
    core.markRead(FID)
    assert.equal(f.unread, 0)
    assert.equal(core.readMarks[readKey(f)], lastIncomingAt(full), '已讀位置推到整批最後一則收到的信')
  })
})

const shot = (n, t) => mk('them', `圖${n}`, t, { photos: [{ id: `p${n}`, kind: 'image', name: `${n}.webp`, bytes: 10, thumb: 'data:image/png;base64,AA', expires_at: '2099-01-01T00:00:00Z', expired: false }] })

test('看大圖：能翻的範圍照原本（整批），不被窄版的 40 則縮小；窗口滿了來新照片張數也更新', async t => {
  const wide = Array.from({ length: 9 }, (_, i) => shot(i + 1, 100 + i))
  const view = wide.slice(-2)
  let state, cp = null
  const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs, ref: el => { cp = el } }) } }
  const m = mountComponent(Shell, V => (state = V.reactive({
    friend, log: view, photoLog: wide, skin: 'aero', noBar: true, active: true, me: { nick: '我' },
    photoApi: { fetch: async () => ({ data_url: 'data:image/png;base64,AA' }), savedState: async () => [] },
  })))
  t.after(() => m.unmount())
  await cp.openPhoto(wide[8].photos[0])
  assert.equal(cp.viewer.total, 9, '共幾張看整批，不是畫出來的 2 則')
  assert.equal(cp.viewer.n, 9)
  state.log = [view[1], shot(10, 200)]
  state.photoLog = [...wide, shot(10, 200)]
  await m.Vue.nextTick(); await m.Vue.nextTick()
  assert.equal(cp.viewer.total, 10, '來新照片、清單長度沒變也要更新張數')
  state.photoLog = [...state.photoLog.slice(1), shot(11, 300)]
  state.log = [view[1], shot(11, 300)]
  await m.Vue.nextTick(); await m.Vue.nextTick()
  assert.equal(cp.viewer.total, 10, '清單滿了：最舊的掉、新的進，張數不變')
  assert.equal(cp.viewer.n, 8, '但正在看的這張往前挪一格，位置要更新')
})
