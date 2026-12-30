import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { segView } from '../../ui/lib/core/ui-kit.mjs'
import { MODE_LABEL } from '../../ui/lib/roster/merge.mjs'
import { DEFAULT_DIMS } from '../../ui/lib/roster/dims.mjs'
import { AsnLookPanel, LOOK_GROUP_NOT_TAB, LOOK_HELP, LOOK_OWN_DEVICE, LOOK_RESET, LOOK_SKIN_SUB, LOOK_USED_BY_TAB, lookItems } from '../../ui/parts/look-panel.mjs'
import { LOOK_CUSTOM } from '../../ui/lib/settings/look-info.mjs'
import { catSummary } from '../../ui/lib/settings/settings-cats.mjs'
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
  for (const t of ['視窗', '對話框設定', '名單']) assert.ok(src.includes(t), t)
  assert.match(src, /asn-look-check/)
})

test('分區順序照設計稿：名單在上，再視窗、對話框設定（#3308）', () => {
  const src = fs.readFileSync(new URL('../../ui/parts/look-panel.mjs', import.meta.url), 'utf8')
  const sec = src.match(/const SECTIONS = \[(.*)\]/)[1]
  assert.deepEqual([...sec.matchAll(/'(frame|mode|dpMode|toolbar|bubble|tabDim|groupDim)'/g)].map(m => m[1]), ['tabDim', 'groupDim', 'frame', 'mode', 'dpMode', 'toolbar', 'bubble'])
})

test('掛載外觀頁：主題、名單、視窗、頭像四個區標題照設計稿的順序（#3308）', () => {
  const m = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, LOOK_CUSTOM.desktop), skin: 'aero', values: { ...ST }, layout: 'split' })
  try {
    assert.deepEqual(m.findAll('.asn-look-sec-h').map(h => h.textContent.trim()), ['主題', '名單', '視窗', '對話框設定'])
    const inSec = m.findAll('.asn-look-sec:not(.is-theme)').map(sec => [...sec.querySelectorAll('.asn-segmented')].map(x => x.getAttribute('aria-label')))
    assert.deepEqual(inSec, [['分頁依', '分組依', '排序依', '夥伴第二行'], ['視窗外框', '介面大小', '視窗模式'], ['頭像模式', '工具列位置', '文字底色']])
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

test('#7066 設定清單「外觀」的摘要跟外觀頁按鈕用同一個字：分頁依、分組依、排序依每一個選項都對得上', () => {
  const m = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, LOOK_CUSTOM.desktop), skin: 'aero', values: { ...ST }, layout: 'split' })
  try {
    for (const [key, title] of [['tabDim', '分頁依'], ['groupDim', '分組依'], ['sortBy', '排序依']]) {
      const segs = m.findAll(`.asn-segmented[aria-label="${title}"] .asn-seg`)
      assert.ok(segs.length >= 3, title)
      for (const seg of segs) {
        const st = { skin: 'aero', ...ST, tabDim: 'none', groupDim: 'none', [key]: seg.dataset.value }
        const want = `${title}${seg.textContent.trim()}`
        assert.ok(catSummary('look', st).split('、').includes(want), `${want}：${catSummary('look', st)}`)
      }
    }
  } finally { m.unmount() }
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
    const rows = m.findAll('.asn-look-opt').filter(r => r.querySelector('.asn-segmented'))
    assert.equal(rows.length, 10)
    assert.equal(m.findAll('.asn-look-opt').length, 11, '多一列組的先後（#3301）')
    for (const row of rows) {
      const name = row.querySelector('.asn-segmented').getAttribute('aria-label')
      assert.equal(row.querySelector('.asn-help')?.getAttribute('aria-label'), `${name}說明`)
      assert.ok(!row.querySelector('.asn-note'), `${name} 說明預設收著`)
    }
    const at = rows.findIndex(r => r.querySelector('.asn-segmented').getAttribute('aria-label') === '視窗外框')
    const help = rows[at].querySelector('.asn-help')
    help.click(); await m.nextTick()
    assert.equal(rows[at].querySelector('.asn-note').textContent.trim(), LOOK_HELP.frame)
    help.click(); await m.nextTick()
    assert.ok(!rows[at].querySelector('.asn-note'))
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

test('#4541 視窗與對話框設定兩區的標題旁沒有「僅電腦版」標籤和說明鈕；手機照舊沒有說明鈕與預覽', () => {
  const m = mountDesktop('aero')
  try {
    const heads = m.findAll('.asn-look-sec:not(.is-theme) .asn-look-sec-top')
    assert.equal(heads.length, 3)
    for (const head of heads) {
      assert.doesNotMatch(head.textContent, /僅電腦版/)
      assert.ok(!head.querySelector('.asn-help'))
    }
  } finally { m.unmount() }
  const p = mountComponent(AsnLookPanel, { items: lookItems(capsAndroid, LOOK_CUSTOM.mobile), skin: 'aero', values: { ...ST }, layout: 'stack' })
  try {
    assertNoEl(p, '.asn-look-shot')
    assert.deepEqual(p.findAll('.asn-look-sec:not(.is-theme) .asn-look-sec-h').map(h => h.textContent), ['名單'])
  } finally { p.unmount() }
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

const sheet = () => fs.readFileSync(new URL('../../ui/parts/style-settings.css', import.meta.url), 'utf8')
const aeroSheet = () => ['base/shared-look.css', 'aero/aero.css'].map(f => fs.readFileSync(new URL(`../../ui/themes/${f}`, import.meta.url), 'utf8')).join('\n')

test('主題卡縮圖照設計稿 114×62（#3308）', () => {
  assert.match(sheet(), /\n\.skin-mini\{[^}]*?width:114px;height:62px/)
  assert.match(sheet(), /\.asn-look-skin\.is-split \.skin-opt\{[^}]*?min-height:123px/)
})

test('主題卡有副標、選中的勾是右上角徽章、單選圓點看不到但還在（#3308）', () => {
  const m = mountDesktop('modern')
  try {
    assert.deepEqual(m.findAll('.skin-opt-sub').map(e => e.textContent), SKINS.map(k => LOOK_SKIN_SUB[k]))
    assert.equal(m.findAll('.skin-opt input[type="radio"]').length, SKINS.length)
  } finally { m.unmount() }
  assert.match(sheet(), /\.is-split \.asn-look-check\{position:absolute;top:-7px;right:-7px/)
  assert.match(sheet(), /\.asn-look-skin\.is-split input\{position:absolute;opacity:0/)
})

test('控制項在名稱欄右邊那一欄、靠列尾（#3308 原本緊接名稱欄，#6305 擁有者改成靠右）', () => {
  assert.match(sheet(), /\.asn-look-opt \.asn-segmented\{grid-column:3;grid-row:1;justify-self:end\}/)
  assert.doesNotMatch(sheet(), /\.asn-look-opt \.asn-segmented\{[^}]*justify-self:start/)
})

test('外觀頁的分段鈕用短字，常數的長字不動（#3308）', () => {
  const m = mountDesktop('aero')
  try {
    const words = label => [...m.find(`.asn-segmented[aria-label="${label}"]`).querySelectorAll('.asn-seg')].map(o => o.textContent)
    assert.deepEqual(words('視窗模式'), ['分離', '整合'])
    assert.deepEqual(words('頭像模式'), ['左', '右', '整合'])
    assert.deepEqual(words('文字底色'), ['透明', '色彩', '自動'])
  } finally { m.unmount() }
  assert.match(MODE_LABEL.split, /視窗/)
})

test('分頁依用掉的那一顆在分組依裡反灰、按了不送出（#3308）', async () => {
  const m = mountDesktop('aero', { ...ST, tabDim: 'engine' })
  try {
    const used = m.find('.asn-segmented[aria-label="分組依"] .asn-seg[data-value="engine"]')
    assert.equal(used.disabled, true)
    assert.equal(used.getAttribute('title'), LOOK_USED_BY_TAB)
    assert.equal(m.findAll('.asn-seg[disabled]').length, 1)
    used.click(); await m.nextTick()
    assert.deepEqual(m.emitted('pick') ?? [], [])
  } finally { m.unmount() }
})

test('名單區有「這台自己的設定」，還原預設送分頁依、分組依、排序依、夥伴第二行與組的先後（#3308、#3301）', async () => {
  const m = mountDesktop('aero')
  try {
    assert.equal(m.find('.asn-look-own').textContent, LOOK_OWN_DEVICE)
    const reset = m.find('.asn-look-reset button')
    assert.equal(reset.textContent.trim(), LOOK_RESET)
    reset.click(); await m.nextTick()
    assert.deepEqual(m.emitted('pick'), [[{ key: 'tabDim', value: DEFAULT_DIMS.tabDim }], [{ key: 'groupDim', value: '' }], [{ key: 'sortBy', value: 'recent' }], [{ key: 'rowLine', value: '' }], [{ key: 'groupOrder', value: [] }]])
  } finally { m.unmount() }
})

test('清新外觀藏了分頁依，還原預設就不去動它存的值（#3308）', async () => {
  const m = mountDesktop('line')
  try {
    m.find('.asn-look-reset button').click(); await m.nextTick()
    assert.deepEqual(m.emitted('pick'), [[{ key: 'groupDim', value: '' }], [{ key: 'sortBy', value: 'recent' }], [{ key: 'rowLine', value: '' }], [{ key: 'groupOrder', value: [] }]])
  } finally { m.unmount() }
})

test('說明用設計稿的字，不提別家產品（#3308）', () => {
  assert.match(LOOK_HELP.mode, /視窗變分頁、分頁變視窗/)
  assert.match(LOOK_HELP.dpMode, /^頭像放哪裡。/)
  assert.match(LOOK_HELP.bubble, /^訊息文字的底色。/)
  assert.doesNotMatch(Object.values(LOOK_HELP).join(''), /LINE/)
})

test('分段鈕每顆最小 92、有段間直線、選中是淡強調色；高與字級不覆寫（#3308）', () => {
  const kit = fs.readFileSync(new URL('../../ui/themes/base/kit.css', import.meta.url), 'utf8')
  const seg = kit.match(/\.asn-segmented \.asn-seg\{([^}]*)\}/)[1]
  assert.match(seg, /min-width:calc\(var\(--sp-5\)\*4 - var\(--sp-1\)\)/)
  assert.match(seg, /border-left:1px solid var\(--line\)/)
  assert.doesNotMatch(seg, /height|font-size/)
  assert.match(kit, /\.asn-seg\.is-on\{background:color-mix\(in srgb,var\(--accent\)/)
})

test('兩張小圖照設計稿的尺寸：視窗 230 與 104、對話 300×196（#3308）', () => {
  assert.match(sheet(), /\.look-win\.is-split\{width:104px\}/)
  assert.match(sheet(), /\.look-win\.is-merged\{width:230px\}/)
  assert.match(sheet(), /\.look-chat\{display:flex;width:300px;height:196px/)
})

test('自訂視窗小圖的標題列三套外觀都是藍色，跟原生分得出來（#3308）', () => {
  assert.doesNotMatch(sheet(), /data-skin="(modern|line)"\] \.look-win/)
  assert.match(aeroSheet(), /\.look-win\.is-custom \.look-win-bar\{background:linear-gradient/)
})
