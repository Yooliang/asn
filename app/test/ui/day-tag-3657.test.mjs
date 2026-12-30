import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { lineRows } from '../../ui/lib/chat/line-chat.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { roomLog } = await import('../../ui/lib/mobile/mobile-rooms.mjs')
probe.unmount()

const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime()
const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const d = n => { const x = new Date(); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - n); return x.getTime() }
const mk = (k, t, text = 'x') => ({ k, t, text, who: '甲' })
const pane = (t, props) => {
  const m = mountComponent(ChatPane, props)
  t.after(() => m.unmount())
  return m
}
const tags = (t, skin) => {
  const m = pane(t, { friend, log: [mk('them', d(40)), mk('me', d(40) + 60000), mk('them', d(1)), mk('me', d(0))], skin, noBar: true })
  return m.findAll('.msgs .l-day').map(e => e.textContent.trim())
}

test('#3657 三種外觀（復古、現代、LINE）都在跨日的地方放日期標籤，寫後面那一則的日子', t => {
  const now = new Date(d(0))
  const old = new Date(d(40))
  const oldText = (old.getFullYear() === now.getFullYear() ? '' : old.getFullYear() + '/') + (old.getMonth() + 1) + '/' + old.getDate()
  for (const skin of ['aero', 'modern', 'line']) assert.deepEqual(tags(t, skin), [oldText, '昨日', '今日'], skin)
})

test('#3657 同一天只有一個標籤；群組的對話一樣有', t => {
  const m = pane(t, { friend, log: [mk('them', d(1)), mk('me', d(1) + 60000), mk('them', d(1) + 120000)], skin: 'aero', noBar: true })
  assert.deepEqual(m.findAll('.msgs .l-day').map(e => e.textContent.trim()), ['昨日'])
  const g = pane(t, { friend: { ...friend, id: 'room:1', room: true }, log: roomLog([{ seq: 1, at: new Date(d(2)).toISOString(), body: '一', from_kind: 'system' }, { seq: 2, at: new Date(d(0)).toISOString(), body: '二', from_kind: 'system' }], [], []), skin: 'modern', noBar: true })
  assert.deepEqual(g.findAll('.msgs .l-day').map(e => e.textContent.trim()).length, 2)
})

test('#3657 跨年的日子帶年份、今年的只有月/日；系統提示那一列也算一天', () => {
  const now = at(2026, 1, 3, 12, 0)
  const rows = lineRows([
    { k: 'them', t: at(2025, 12, 31, 9, 0) },
    { k: 'sys', text: 's', t: at(2026, 1, 2, 9, 0) },
    { k: 'me', t: at(2026, 1, 2, 9, 1) },
    { k: 'them', t: at(2026, 1, 3, 9, 0) },
  ], { now })
  assert.deepEqual(rows.map(r => r.pill), ['2025/12/31', '昨日', '', '今日'])
})

test('#3657 往上載入更早的訊息：接縫處的標籤對，不重複、不漏', () => {
  const now = at(2026, 11, 14, 12, 0)
  const newer = [{ k: 'them', t: at(2026, 11, 13, 9, 0) }, { k: 'me', t: at(2026, 11, 14, 9, 0) }]
  const older = [{ k: 'them', t: at(2026, 11, 12, 9, 0) }, { k: 'me', t: at(2026, 11, 13, 8, 0) }]
  assert.deepEqual(lineRows(newer, { now }).map(r => r.pill), ['昨日', '今日'])
  assert.deepEqual(lineRows([...older, ...newer], { now }).map(r => r.pill), ['11/12', '昨日', '', '今日'])
})

test('#3657 開著過了午夜，「今日」跟著變成「昨日」', async t => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: new Date(2026, 10, 14, 23, 30).getTime() })
  const m = pane(t, { friend, log: [mk('them', at(2026, 11, 14, 22, 0))], skin: 'aero', noBar: true })
  let before, after
  try {
    await m.nextTick()
    before = m.findAll('.msgs .l-day').map(e => e.textContent.trim())
    mock.timers.tick(61 * 60 * 1000)
    await m.nextTick()
    await m.nextTick()
    after = m.findAll('.msgs .l-day').map(e => e.textContent.trim())
  } finally {
    mock.timers.reset()
  }
  assert.deepEqual(before, ['今日'])
  assert.deepEqual(after, ['昨日'])
})

test('#3657 樣式：標籤的樣式在共用的樣式檔，不只在 LINE 外觀', () => {
  const css = fs.readFileSync(new URL('../../ui/themes/base/style.css', import.meta.url), 'utf8')
  assert.match(css, /^\.l-day\{/m)
})

test('#3657 夥伴操作做完留的那一行（event）跨日也有日期標籤，三種外觀都一樣，那一行照常顯示', t => {
  const ev = (t, text) => ({ k: 'sys', t, text, event: true })
  for (const skin of ['aero', 'modern', 'line']) {
    const m = pane(t, { friend, log: [mk('them', d(1)), ev(d(1) + 60000, '已開好'), ev(d(0), '已停止'), mk('me', d(0) + 60000)], skin, noBar: true })
    const kids = [...m.findAll('.msgs .l-day, .msgs .sys')].map(e => (e.classList.contains('l-day') ? '標籤:' : '提示:') + e.textContent.trim().replace(/^[^\u3000]*\u3000/, ''))
    assert.deepEqual(kids, ['標籤:昨日', '提示:已開好', '標籤:今日', '提示:已停止'], skin)
  }
})

const fakeScreen = () => {
  const subs = new Set()
  let shown = true
  return {
    visible: () => shown,
    onVisibility: fn => { subs.add(fn); return () => subs.delete(fn) },
    set: v => { shown = v; for (const fn of [...subs]) fn() },
    count: () => subs.size,
  }
}

test('#3657 睡著一夜後早上打開（畫面變可見），「今日」變成「昨日」', async t => {
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 14, 23, 30).getTime() })
  t.after(() => mock.timers.reset())
  const screen = fakeScreen()
  const m = pane(t, { friend, log: [mk('them', at(2026, 11, 14, 22, 0))], skin: 'aero', noBar: true, screen })
  await m.nextTick()
  const read = () => m.findAll('.msgs .l-day').map(e => e.textContent.trim())
  assert.deepEqual(read(), ['今日'])
  mock.timers.setTime(new Date(2026, 10, 15, 8, 0).getTime())
  screen.set(false)
  await m.nextTick()
  assert.deepEqual(read(), ['今日'])
  screen.set(true)
  await m.nextTick()
  await m.nextTick()
  assert.deepEqual(read(), ['昨日'])
})

test('#3657 沒給畫面物件照常運作；卸載後取消訂閱', async t => {
  const none = pane(t, { friend, log: [mk('them', d(0))], skin: 'aero', noBar: true })
  assert.deepEqual(none.findAll('.msgs .l-day').map(e => e.textContent.trim()), ['今日'])
  const screen = fakeScreen()
  const m = pane(t, { friend, log: [mk('them', d(0))], skin: 'aero', noBar: true, screen })
  await m.nextTick()
  assert.equal(screen.count(), 1)
  m.unmount()
  assert.equal(screen.count(), 0)
})
