import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8')
const rule = (css, selector) => {
  const hits = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1].trim() === selector)
  assert.equal(hits.length, 1, `${selector} 應恰有一條規則`)
  return Object.fromEntries(hits[0][2].split(';').map(s => s.trim()).filter(Boolean).map(s => [s.slice(0, s.indexOf(':')).trim(), s.slice(s.indexOf(':') + 1).trim()]))
}
const sides = margin => {
  const p = margin.split(/\s+/)
  return { left: p[3] ?? p[1] ?? p[0], right: p[1] ?? p[0] }
}

test('#6303 設定頁有寬度上限的區塊撐滿到上限、左右自動留白置中，上限不變', () => {
  const cases = [
    ['parts/parts.css', '.asn-sec', 'calc(var(--sp-5) * 33)'],
    ['parts/style-settings.css', '.asn-look-sec', 'var(--set-page-max)'],
    ['parts/style-settings.css', '.ad-page', 'var(--set-page-max)'],
    ['themes/base/mobile.css', '.m-known-edit', '560px'],
  ]
  for (const [file, selector, max] of cases) {
    const d = rule(read(file), selector)
    assert.equal(d['max-width'], max, `${selector} 的最寬不變`)
    assert.equal(d.width, '100%', `${selector} 要撐滿到上限，左右 auto 才不會在彈性排版裡縮成內容寬`)
    assert.ok(d.margin, `${selector} 要有 margin`)
    assert.deepEqual(sides(d.margin), { left: 'auto', right: 'auto' }, `${selector} 左右要 auto 置中`)
  }
})

test('#6303 區塊之間的上下間距走共用變數', () => {
  assert.match(rule(read('parts/parts.css'), '.asn-sec').margin, /^0 auto var\(--sp-4\)$/)
  assert.match(rule(read('parts/style-settings.css'), '.asn-look-sec').margin, /^0 auto var\(--sp-5\)$/)
})

test('#6303 設備改名框：電腦寬版與手機的設定都用 m-known-edit 那個表單，置中的規則要下在它身上', () => {
  for (const page of ['pages/list/list.html', 'pages/panel/panel.html']) {
    const wide = [...read(page).matchAll(/<settings-panel\b[^>]*>/g)].map(m => m[0]).filter(tag => /:cat-key=/.test(tag))
    assert.equal(wide.length, 1, `${page} 有一個寬版設定面板`)
    assert.match(wide[0], /\sdevice-stack[\s>]/, `${page} 的寬版設定面板帶 device-stack，設備詳情走直排版`)
  }
  const detail = read('parts/device-detail.mjs')
  assert.match(detail, /<form class="m-known-edit" v-if="renaming"/, '直排版的改名表單是 m-known-edit')
})
