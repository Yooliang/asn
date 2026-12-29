import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { NOTICE_CATS } from '../../ui/lib/notice/notice.mjs'
import { AsnNoticePage } from '../../ui/parts/notice-page.mjs'
import { AsnNoticeFeedList } from '../../ui/parts/notice-feed-list.mjs'

const LOCAL = { key: 'local-1', title: '本機通知', summary: '', t: 5, actions: [], dismissible: true }
const chips = m => m.findAll('.nt-chip').map(e => e.textContent.trim())
const chip = (m, label) => m.findAll('.nt-chip').find(e => e.textContent.trim() === label)
const button = m => m.find('.m-head .m-notice-filter')
const press = m => m.trigger(button(m), 'click')

test('#8579 手機通知頁：篩選那排預設不顯示，標題右邊只有圖示；按了出現、再按收起', async () => {
  const m = mountComponent(AsnNoticePage, { rows: [LOCAL], unreadCount: 0 })
  assertNoEl(m, '.nt-chips')
  assert.equal(button(m).textContent.trim(), '')
  assert.ok(button(m).querySelector('svg[data-icon="filter"] path'))
  assert.equal(button(m).getAttribute('aria-label'), '篩選通知')
  assert.equal(button(m).getAttribute('aria-expanded'), 'false')
  await press(m)
  assert.deepEqual(chips(m), NOTICE_CATS.map(c => c.label))
  assert.equal(button(m).getAttribute('aria-expanded'), 'true')
  await press(m)
  assertNoEl(m, '.nt-chips')
  assert.equal(button(m).getAttribute('aria-expanded'), 'false')
  m.unmount()
})

test('#8579 選了分類再收起來：照樣只看那一類，圖示看得出有在篩；選回全部就恢復', async () => {
  const m = mountComponent(AsnNoticePage, { rows: [LOCAL], unreadCount: 0 })
  await press(m)
  await m.trigger(chip(m, '額度'), 'click')
  await press(m)
  assertNoEl(m, '.nt-chips')
  assertNoEl(m, 'asn-notice-list')
  assert.equal(button(m).classList.contains('on'), true)
  assert.equal(button(m).getAttribute('aria-label'), '篩選通知，現在只看「額度」')
  await press(m)
  assert.equal(chip(m, '額度').getAttribute('aria-pressed'), 'true')
  await m.trigger(chip(m, '全部'), 'click')
  assert.ok(m.find('asn-notice-list'))
  assert.equal(button(m).classList.contains('on'), false)
  assert.equal(button(m).getAttribute('aria-label'), '篩選通知')
  m.unmount()
})

test('#8579 電腦寬畫面的分類列照舊一直都在', () => {
  const m = mountComponent(AsnNoticeFeedList, { cats: NOTICE_CATS, rows: [], unreadCount: 0 })
  assert.deepEqual(chips(m), NOTICE_CATS.map(c => c.label))
  assertNoEl(m, '.m-notice-filter')
  m.unmount()
})
