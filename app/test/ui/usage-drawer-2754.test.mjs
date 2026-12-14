import { test } from 'node:test'
import assert from 'node:assert/strict'
import { usageView, compactRemain } from '../../ui/lib/usage/usage-model.mjs'
import { UsageSheet } from '../../ui/lib/usage/usage-bar.mjs'
import { mountComponent } from '../helpers/render.mjs'

const U = (o = {}) => ({ has: true, account: null, ctxPct: null, compact: 2, compactLimit: 3, tokens: { total: 66230000, here: 2770000, before: 63460000, sub: 0, cacheRead: 96310000 }, ageSec: 40, device: '工作機', calc: 'idle', calcError: '', ...o })
const F = (o = {}, u = U()) => ({ engine: 'claude', contextPct: 28, contextUsed: 112000, contextLimit: 400000, usage: u, ...o })
const view = (f = F(), o = {}) => usageView(f, { account: { vendor: 'claude', email: 'x@example.test' }, now: new Date(2026, 11, 6, 12).getTime(), ...o })

test('內容用量：長條下已用／上限真實數字；缺數字退百分比句；讀不到灰骨架', () => {
  assert.equal(view().ctxDetail.line, '已用 11.2 萬／40 萬')
  assert.equal(view(F({ contextUsed: null, contextLimit: null })).ctxDetail.line, '已用掉上限的 28%')
  assert.equal(view(F({ contextUsed: undefined, contextLimit: undefined })).ctxDetail.line, '已用掉上限的 28%')
  assert.equal(view(F({ contextUsed: 0, contextLimit: 0 })).ctxDetail.line, '已用掉上限的 28%')
  const none = view(F({ contextPct: null, contextUsed: null, contextLimit: null }))
  assert.equal(none.ctxDetail.pct, null)
  assert.equal(none.ctxDetail.line, '目前讀不到這個視窗的內容用量')
  assert.equal(view().ctxDetail.tip[0], '內容用量：此刻這個視窗的對話佔了多少。上限是這個視窗會自動壓縮的大小，滿了會被壓縮，壓縮後會掉下來。')
  assert.doesNotMatch(view().ctxDetail.tip.join(' '), /同一次計算|模型一次能看/)
})

test('壓縮次數：還差算法、沒開自動交接、次數不明、到交接琥珀句', () => {
  assert.equal(compactRemain(1, 3), 1)
  assert.equal(compactRemain(2, 3), 0)
  assert.equal(view(F({}, U({ compact: 1 }))).compactDetail.line, '已壓縮 1 次・設定 3 次交接・還差 1 次')
  assert.equal(view(F({}, U({ compactLimit: null }))).compactDetail.line, '已壓縮 2 次・自動交接未開啟')
  assert.equal(view(F({}, U({ compact: null }))).compactDetail.line, '壓縮次數目前不明')
  assert.equal(view(F({ contextPct: 91 })).compactDetail.line, '已壓縮 2 次，請交接')
})

test('累積 token：快取讀取改名、一行小字電腦與更新、太舊換黃點句', () => {
  const v = view()
  assert.equal(v.tokens.cache, '快取讀取 9,631 萬')
  assert.equal(v.tokens.meta, '工作機・剛剛更新')
  assert.ok(v.tokens.tipLines.some(t => t.includes('含寫入快取')))
  const stale = view(F({}, U({ ageSec: 3 * 3600 })))
  assert.equal(stale.tokens.meta, '')
  assert.equal(stale.stale.note, '資料是 3 小時前的（工作機）')
})

test('抽屜：三區順序、問號各自開關說明、沒有校準、重新起算最後', async () => {
  const m = mountComponent(UsageSheet, { view: view() })
  try {
    const heads = m.findAll('.usage-sheet-h').map(h => h.textContent.replace('？', '').trim())
    assert.deepEqual(heads.slice(0, 2), ['內容用量', '壓縮次數2 次'])
    assert.ok(heads[2].startsWith('累積 token'))
    assert.equal(m.findAll('.asn-help').length, 3)
    assert.equal(m.findAll('.usage-sheet-h .asn-note').length, 0)
    await m.trigger(m.findAll('.asn-help')[0], 'click')
    assert.equal(m.findAll('.usage-sheet-h .asn-note').length, 1)
    await m.trigger(m.findAll('.asn-help')[1], 'click')
    assert.equal(m.findAll('.usage-sheet-h .asn-note').length, 2)
    await m.trigger(m.findAll('.asn-help')[0], 'click')
    assert.equal(m.findAll('.usage-sheet-h .asn-note').length, 1)
    assert.doesNotMatch(m.find('.usage-sheet').textContent, /校準數字/)
    const sec = m.findAll('.usage-sec')[2]
    assert.ok(sec.querySelector('.usage-sheet-since > .usage-sheet-since-btn'), '重新起算在分隔線那層裡面')
  } finally { m.unmount() }
})

test('其他廠牌無用量：只有無用量資料、沒有問號與鈕', () => {
  const m = mountComponent(UsageSheet, { view: view(F({ engine: 'codex', contextPct: null, contextUsed: null, contextLimit: null }, null)) })
  try {
    assert.match(m.find('.usage-sheet').textContent, /無用量資料/)
    assert.equal(m.findAll('.asn-help').length, 0)
    assert.equal(m.findAll('button').length, 0)
  } finally { m.unmount() }
})

test('重新起算鈕不縮、抽屜不接 recalc 死線', async () => {
  const fs = await import('node:fs')
  const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
  assert.match(read('../../ui/themes/base/mobile.css'), /\.usage-sec>:not\(\.usage-sheet-h\):not\(\.usage-sheet-since\)\{margin-left:14px\}/)
  assert.doesNotMatch(read('../../ui/pages/list/list.html'), /<usage-sheet[^>]*@recalc/)
  assert.doesNotMatch(read('../../ui/pages/m/m.html'), /<usage-sheet[^>]*@recalc/)
  assert.doesNotMatch(read('../../ui/pages/list/use-narrow-chat.mjs'), /recalcUsage/)
  assert.doesNotMatch(read('../../ui/pages/m/use-usage-sheet.mjs'), /recalcUsage/)
})
