import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { segView } from '../../ui/lib/core/ui-kit.mjs'
import { AsnLookPanel, LOOK_DESKTOP_ONLY, LOOK_GROUP_NOT_TAB, LOOK_HELP, lookItems } from '../../ui/parts/look-panel.mjs'
import { LOOK_CUSTOM } from '../../ui/lib/settings/look-info.mjs'
import { SKINS } from '../../ui/lib/settings/skin.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'

const ST = { frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color', tabDim: 'engine', groupDim: 'device' }

test('分段鈕：只有現值那段勾著，壞選項濾掉（#3308）', () => {
  assert.deepEqual(segView([{ value: 'custom', label: '自訂' }, { value: 'native', label: '原生' }], 'native'),
    [{ value: 'custom', label: '自訂', checked: false }, { value: 'native', label: '原生', checked: true }])
  assert.deepEqual(segView(null, 'x'), [])
  assert.deepEqual(segView([{ value: 1 }, null, { value: 'a' }], 'a'), [{ value: 'a', label: 'a', checked: true }])
})

test('外觀頁不再有整頁寬下拉，分區與主題打勾在（#3308）', () => {
  const src = fs.readFileSync(new URL('../../ui/parts/look-panel.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /<select/)
  assert.match(src, /asn-segmented/)
  for (const t of ['視窗', '頭像、工具列與文字', '名單']) assert.ok(src.includes(t), t)
  assert.match(src, /asn-look-check/)
})

test('分區順序照 #1547 定案：視窗外框、視窗模式、頭像模式、工具列位置、文字底色、分頁依、分組依（#3308）', () => {
  const src = fs.readFileSync(new URL('../../ui/parts/look-panel.mjs', import.meta.url), 'utf8')
  const sec = src.match(/const SECTIONS = \[(.*)\]/)[1]
  assert.deepEqual([...sec.matchAll(/'(frame|mode|dpMode|toolbar|bubble|tabDim|groupDim)'/g)].map(m => m[1]), ['frame', 'mode', 'dpMode', 'toolbar', 'bubble', 'tabDim', 'groupDim'])
})

test('掛載外觀頁：畫面上有三個區標題，文字與順序照定案（#3308）', () => {
  const m = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, LOOK_CUSTOM.desktop), skin: 'aero', values: { ...ST }, layout: 'split' })
  try {
    assert.deepEqual(m.findAll('.asn-look-sec-h').map(h => h.textContent.trim()), ['視窗', '頭像、工具列與文字', '名單'])
    const inSec = m.findAll('.asn-look-sec').map(sec => [...sec.querySelectorAll('.asn-segmented')].map(x => x.getAttribute('aria-label')))
    assert.deepEqual(inSec, [['視窗外框', '視窗模式'], ['頭像模式', '工具列位置', '文字底色'], ['分頁依', '分組依']])
  } finally { m.unmount() }
})

test('掛載外觀頁：電腦與手機都只有選中的主題卡有勾（#3308）', () => {
  for (const [caps, custom, layout, skin] of [[capsDesktop, LOOK_CUSTOM.desktop, 'split', 'modern'], [capsAndroid, LOOK_CUSTOM.mobile, 'stack', 'line']]) {
    const m = mountComponent(AsnLookPanel, { items: lookItems(caps, custom), skin, values: { ...ST }, layout })
    try {
      const cards = m.findAll('label.skin-opt')
      assert.deepEqual(cards.map(c => c.querySelector('input[type="radio"]').value), SKINS)
      assert.deepEqual(cards.map(c => c.querySelector('.asn-look-check')?.textContent ?? null), SKINS.map(k => k === skin ? '✓' : null), `${layout} 只有 ${skin} 那張卡有勾`)
    } finally { m.unmount() }
  }
})

test('分段鈕與分區、打勾的新樣式選擇器都在（#3308）', () => {
  const kit = fs.readFileSync(new URL('../../ui/themes/base/kit.css', import.meta.url), 'utf8')
  const set = fs.readFileSync(new URL('../../ui/parts/style-settings.css', import.meta.url), 'utf8')
  for (const sel of ['.asn-segmented{', '.asn-segmented .asn-seg{', '.asn-segmented .asn-seg.is-on{']) assert.ok(kit.includes(sel), sel)
  for (const sel of ['.asn-look-check{', '.asn-look-sec{', '.asn-look-sec-h{']) assert.ok(set.includes(sel), sel)
})

const mountDesktop = (skin, values = ST) => mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, LOOK_CUSTOM.desktop), skin, values: { ...values }, layout: 'split' })

test('外觀頁每一項旁都有「？」，點了才出那一行，再點收起（#3308）', async () => {
  const m = mountDesktop('aero')
  try {
    const rows = m.findAll('.asn-look-opt')
    assert.equal(rows.length, 7)
    for (const row of rows) {
      const name = row.querySelector('.asn-segmented').getAttribute('aria-label')
      assert.equal(row.querySelector('.asn-help')?.getAttribute('aria-label'), `${name}說明`)
      assert.ok(!row.querySelector('.asn-note'), `${name} 說明預設收著`)
    }
    const help = rows[0].querySelector('.asn-help')
    help.click(); await m.nextTick()
    assert.equal(rows[0].querySelector('.asn-note').textContent.trim(), LOOK_HELP.frame)
    help.click(); await m.nextTick()
    assert.ok(!rows[0].querySelector('.asn-note'))
  } finally { m.unmount() }
})

test('「不能與分頁依相同」只在有分頁依的外觀才寫（#3308）', async () => {
  for (const [skin, tail] of [['aero', LOOK_GROUP_NOT_TAB], ['line', '']]) {
    const m = mountDesktop(skin)
    try {
      m.find('.asn-help[aria-label="分組依說明"]').click(); await m.nextTick()
      assert.equal(m.find('.asn-note').textContent.trim(), LOOK_HELP.groupDim + tail, skin)
    } finally { m.unmount() }
  }
})

test('「僅電腦版」標在視窗與頭像兩區、名單不標；手機沒有（#3308）', () => {
  const m = mountDesktop('aero')
  try {
    assert.deepEqual(m.findAll('.asn-look-sec').map(sec => sec.querySelector('.asn-look-only')?.textContent ?? ''), [LOOK_DESKTOP_ONLY.tag, LOOK_DESKTOP_ONLY.tag, ''])
  } finally { m.unmount() }
  const p = mountComponent(AsnLookPanel, { items: lookItems(capsAndroid, LOOK_CUSTOM.mobile), skin: 'aero', values: { ...ST }, layout: 'stack' })
  try { for (const sel of ['.asn-look-only', '.asn-help', '.asn-look-shot']) assertNoEl(p, sel, sel) } finally { p.unmount() }
})

test('視窗小圖照外框與視窗模式畫（#3308）', () => {
  for (const [frame, mode, kind, count] of [['custom', 'merged', 'is-custom', 1], ['native', 'split', 'is-native', 2]]) {
    const m = mountDesktop('aero', { ...ST, frame, mode })
    try {
      const wins = m.findAll('.look-win')
      assert.equal(wins.length, count, mode)
      assert.ok(wins.every(w => w.classList.contains(kind)), frame)
      assert.equal(m.findAll('.look-win-tabs').length, mode === 'merged' ? 1 : 0)
    } finally { m.unmount() }
  }
})

test('頭像與文字小圖照頭像模式與文字底色畫（#3308）', () => {
  const cases = [
    ['left', 'none', 'look-side-left', 0, ['tone-none', 'tone-none', 'tone-none']],
    ['right', 'color', 'look-side-right', 0, ['tone-same', 'tone-same', 'tone-same']],
    ['inline', 'auto', 'dp-inline', 2, ['tone-them', 'tone-me', 'tone-them']],
  ]
  for (const [dpMode, bubble, cls, faces, tones] of cases) {
    const m = mountDesktop('aero', { ...ST, dpMode, bubble })
    try {
      assert.ok(m.find('.look-chat').classList.contains(cls), dpMode)
      assert.equal(m.findAll('.look-chat-log .look-face').length, faces, dpMode)
      assert.equal(m.findAll('.look-chat-side').length, dpMode === 'inline' ? 0 : 1, dpMode)
      assert.deepEqual(m.findAll('.look-chat .m-body').map(b => [...b.classList].find(c => c.startsWith('tone-'))), tones, bubble)
    } finally { m.unmount() }
  }
})

test('LINE 外觀藏了頭像模式與文字底色，就不畫那張小圖（#3308）', () => {
  const m = mountDesktop('line')
  try {
    assertNoEl(m, '.look-chat', 'LINE 沒有頭像與文字小圖')
    assert.ok(m.findAll('.look-win').length > 0)
  } finally { m.unmount() }
})

test('主題卡縮圖比原本的 112×66 小（#3308）', () => {
  const css = fs.readFileSync(new URL('../../ui/parts/style-settings.css', import.meta.url), 'utf8')
  const [, w, h] = css.match(/\.skin-mini\{[^}]*?width:(\d+)px;height:(\d+)px/)
  assert.ok(Number(w) < 112 && Number(h) < 66, `${w}×${h}`)
})

test('現代與清新外觀的自訂視窗小圖用外觀自己的標題列顏色，不是 Aero 藍（#3308）', () => {
  const css = fs.readFileSync(new URL('../../ui/parts/style-settings.css', import.meta.url), 'utf8')
  for (const skin of ['modern', 'line']) {
    const bar = css.match(new RegExp(`:root\\[data-skin="${skin}"\\] \\.look-win\\.is-custom \\.look-win-bar[^{]*\\{([^}]*)\\}`))?.[1] ?? ''
    assert.match(bar, /background:var\(--panel-head\);color:var\(--title-fg\)/, skin)
  }
})
