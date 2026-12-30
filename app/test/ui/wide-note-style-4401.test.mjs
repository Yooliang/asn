import test from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { mountComponent } from '../helpers/render.mjs'
import { AsnNotifyPanel, notifyItems } from '../../ui/parts/notify-panel.mjs'
import { BROWSER_NOTIFY_TEXT } from '../../ui/lib/notice/browser-notify.mjs'
import { AsnGuideList } from '../../ui/parts/guide-page.mjs'
import { guideListFor } from '../../ui/lib/mobile/mobile-guides.mjs'

const PAGE = join(dirname(fileURLToPath(import.meta.url)), '../../ui/pages/list/list.html')
const wideCss = () => [...readFileSync(PAGE, 'utf8').matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)]
  .map(m => m[0]).filter(tag => !/media="not all"/.test(tag))
  .map(tag => readFileSync(join(dirname(PAGE), /href="([^"]+)"/.exec(tag)[1]), 'utf8')).join('\n')
const rulesOf = (css, sel) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1].split(',').some(s => s.trim().split('\n').at(-1).trim() === sel)).map(m => m[2]).join(';')

test('#4401 寬版：瀏覽器擋下通知的提示用共用的失敗樣式，寬版載入的樣式裡有它的顏色', () => {
  const m = mountComponent(AsnNotifyPanel, { items: notifyItems({ browserNotify: true }), browser: { checked: false, note: BROWSER_NOTIFY_TEXT.denied }, layout: 'split' })
  try {
    const note = m.find('.asn-status')
    assert.equal(note?.textContent.trim(), BROWSER_NOTIFY_TEXT.denied)
    assert.ok(note.classList.contains('k-fail'))
    assert.match(rulesOf(wideCss(), '.asn-status.k-fail'), /color:/)
  } finally { m.unmount() }
})

test('#4401 寬版使用指引：「要用電腦」標籤的底色、框和不斜體，寬版載入的樣式裡都有', () => {
  const list = guideListFor('web').filter(g => g.badge)
  assert.ok(list.length > 0)
  const m = mountComponent(AsnGuideList, { guides: list, wide: true })
  try {
    const badge = m.find('.guide-item .m-guide-badge')
    assert.ok(badge, '寬版要有標籤')
    assert.ok(badge.classList.contains('is-desktop'))
    const css = wideCss()
    assert.match(rulesOf(css, '.m-guide-badge'), /font-style:normal/)
    assert.match(rulesOf(css, '.m-guide-badge'), /border-style:solid/)
    assert.match(rulesOf(css, '.m-guide-badge.is-desktop'), /background:/)
  } finally { m.unmount() }
})
