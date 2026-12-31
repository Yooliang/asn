import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { groupItems, groupOrderRows } from '../../ui/lib/roster/dims.mjs'
import { chatListRows } from '../../ui/lib/roster/recent.mjs'
import { withUnreadGroup } from '../../ui/lib/roster/unread-group.mjs'
import { groupUnread } from '../../ui/lib/roster/tabs.mjs'
import { AsnGroupHead } from '../../ui/parts/group-head.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NOW = Date.parse('2026-12-23T02:00:00Z')
const f = (nick, status, extra = {}) => ({ id: `H/${nick}`, node: 'H', device: '家用', nick, status, engine: 'claude', ...extra })
const friends = [f('米', 'online', { activity: 'active', unread: 2 }), f('豆', 'online', { activity: 'idle', unread: 0 }), f('麥', 'offline', { unread: 3 })]
const rows = chatListRows({ friends, logOf: id => (id === 'H/米' ? [{ k: 'them', t: NOW - 1000 }] : []), rooms: [], now: NOW })

test('#5966 「未讀」組只有分組依狀態才有：狀態有、設備／廠商／不分組都沒有，對話留在原本的組', () => {
  for (const dim of ['status']) {
    const out = withUnreadGroup(groupItems(friends, dim, { selfNode: 'H' }), rows, '', () => '', dim)
    assert.ok(out.some(g => g.key === 'unread'))
  }
  for (const dim of ['device', 'engine', 'none']) {
    const base = groupItems(friends, dim, { selfNode: 'H' })
    const out = withUnreadGroup(base, rows, '', () => '', dim)
    assert.equal(out.some(g => g.key === 'unread'), false, dim)
    assert.deepEqual(out.flatMap(g => g.items.map(x => x.id)).sort(), friends.map(x => x.id).sort(), dim + '：每位都還在原本的組')
  }
})

test('#5966 「組的先後」只在分組依狀態時列「未讀」', () => {
  assert.equal(groupOrderRows('status', []).some(r => r.key === 'unread'), true)
  for (const dim of ['device', 'engine', 'none']) assert.equal(groupOrderRows(dim, []).some(r => r.key === 'unread'), false, dim)
})

test('#5966 拿掉「未讀」段後紅點仍找得到是誰：組標題帶未讀數、收合時也看得到', () => {
  assert.equal(groupUnread({ kind: 'device', items: friends }), 5)
  assert.equal(groupUnread({ kind: 'archived', items: friends }), 0)
  assert.equal(groupUnread({ kind: 'unread', items: friends }), 0)
  assert.equal(groupUnread({ kind: 'device', items: [{ unread: 0 }, {}] }), 0)
  for (const collapsed of [false, true]) {
    const w = mountComponent(AsnGroupHead, { heading: '家用 (2/3)', collapsed, unread: 5 })
    try {
      assert.equal(w.find('.unread').textContent.trim(), '5')
      assert.equal(w.find('.unread').getAttribute('aria-label'), '5 則未讀')
    } finally { w.unmount() }
  }
  const none = mountComponent(AsnGroupHead, { heading: '家用 (2/3)', collapsed: true })
  try { assert.ok(!none.find('.unread')) } finally { none.unmount() }
})

test('#5966 接線：名單依實際顯示的分組依判斷要不要加「未讀」、標題帶未讀數', () => {
  assert.match(read('../../ui/pages/list/use-tabs-prefs.mjs'), /normalizeSearchQuery\(query\.value\), lastOf, shownDim\.value\)/)
  assert.match(read('../../ui/pages/list/list.html'), /:unread="groupUnread\(g\)"/)
})

test('#5966 預覽站「有夥伴傳來未讀訊息」：寬版等「未讀」組標題，窄版改等組標題上的未讀數', async () => {
  const { SCREENS } = await import('../../../site_demo/lib/screens.mjs')
  const list = SCREENS.filter(s => s.id === 'd-list')[0]
  const unread = list.states.filter(s => s.id === 'unread')[0]
  const waits = unread.steps.filter(s => s.wait && s.wait.includes('.g-head'))
  const labelWait = waits.filter(s => s.text === '未讀')
  assert.equal(labelWait.length, 1)
  assert.ok(labelWait[0].from > 0 && labelWait[0].below === undefined, '等「未讀」字的步驟只能在寬版')
  const countWait = waits.filter(s => s.wait.includes('.unread'))
  assert.equal(countWait.length, 1)
  assert.ok(countWait[0].below > 0 && countWait[0].from === undefined, '等未讀數的步驟只能在窄版')
})
