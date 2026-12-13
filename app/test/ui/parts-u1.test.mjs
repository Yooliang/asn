// 共用零件 U1（#1763 F2）：設定項目基本件在三種平台能力 × 三種外觀下都能渲染；--asn-hit 依 data-input（指標 28、觸控 44）；
// parts.css 只用變數、不寫死顏色與尺寸；殼設的 data-input／data-layout 沒有任何現有樣式用到（所以不改變畫面）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PARTS_U1, selectOptions } from '../../ui/parts/setting-parts.mjs'
import { UI_KIT } from '../../ui/lib/core/ui-kit.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { ATTRS_DESKTOP, ATTRS_ANDROID, ATTRS_WEB, applyPlatformAttrs } from '../../ui/shells/platform-attrs.mjs'
import { mountComponent } from '../helpers/render.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const CSS = read('../../ui/parts/parts.css')

const PLATFORMS = [['desktop', capsDesktop, ATTRS_DESKTOP], ['android', capsAndroid, ATTRS_ANDROID], ['web', capsWeb, ATTRS_WEB]]
const SKINS = ['aero', 'modern', 'line']

// 一張完整的設定卡：每種基本件各一個
const Demo = {
  components: { ...PARTS_U1 },
  data: () => ({ on: false, mode: 'b', name: '甲', hits: 0 }),
  template: `<asn-setting-card title="外觀">
    <asn-setting-row label="啟用" hint="一句說明"><asn-toggle v-model="on" label="開啟"></asn-toggle></asn-setting-row>
    <asn-setting-row label="模式"><asn-select v-model="mode" :options="[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }]" label="模式"></asn-select></asn-setting-row>
    <asn-setting-row label="名稱"><asn-text v-model="name" inputmode="text" enterkeyhint="done" label="名稱"></asn-text></asn-setting-row>
    <asn-part-button level="primary" @click="hits++">儲存</asn-part-button>
    <asn-note>這是一行說明</asn-note>
    <asn-note kind="warn" action-label="重開">要處理的狀況</asn-note>
  </asn-setting-card>`,
}

for (const [pname, caps, attrs] of PLATFORMS) {
  for (const skin of SKINS) {
    test(`U1 基本件在 ${pname} × ${skin} 都能渲染，結構與需要的屬性都在`, async () => {
      assert.ok(caps && attrs)
      const m = mountComponent(Demo, {})
      try {
        const root = m.document.documentElement
        root.setAttribute('data-skin', skin); applyPlatformAttrs(root, attrs)
        assert.equal(root.getAttribute('data-input'), attrs.input); assert.equal(root.getAttribute('data-layout'), attrs.layout)
        await settle(m)
        const q = s => m.find(s)
        assert.ok(q('section.asn-card > h3.asn-card-title'), '卡片與標題')
        assert.equal(m.findAll('.asn-row').length, 3, '三列')
        assert.ok(q('.asn-row-hint'), '列的說明')
        const chk = q('button.asn-switch[role=switch]'); assert.ok(chk, '開關'); assert.equal(chk.getAttribute('aria-checked'), 'false'); assert.equal(chk.getAttribute('aria-label'), '開啟')
        const sel = q('select.asn-select'); assert.deepEqual([...sel.options].map(o => o.value), ['a', 'b'])
        assert.equal(sel.getAttribute('aria-label'), '模式')
        const tx = q('input.asn-text')
        assert.equal(tx.getAttribute('enterkeyhint'), 'done', '手機要保留 enterkeyhint'); assert.equal(tx.getAttribute('inputmode'), 'text', '手機要保留 inputmode')
        assert.equal(tx.value, '甲')
        const bt = q('button.asn-btn.lv-primary.asn-part-btn'); assert.ok(bt, '按鈕用的是 #2105 的共用按鈕')
        assert.ok(q('p.asn-note'))
        assert.ok(q('p.asn-note.asn-note-info[role=note]'), '說明文字是共用的 info 提示')
        assert.ok(q('p.asn-note.asn-note-warn[role=status] button'), 'warn 提示附動作')
        // 互動：開關、下拉、按鈕
        await m.trigger(chk, 'click'); await settle(m); assert.equal(chk.getAttribute('aria-checked'), 'true', 'v-model 跟著翻過來')
        await m.trigger(bt, 'click')
        await settle(m)
      } finally { m.unmount() }
    })
  }
}

test('U1 事件：開關、下拉、輸入框在確認時才送出；Enter 會讓輸入框失焦；按鈕沿用共用按鈕的規則', async () => {
  const { AsnToggle, AsnSelect, AsnText, AsnPartButton } = PARTS_U1
  const t = mountComponent(AsnToggle, { modelValue: false, label: '開' })
  try {
    await settle(t)
    assert.equal(t.findAll('input').length, 0, '不是勾選框（#2718）')
    const sw = t.find('button[role=switch]')
    assert.equal(sw.getAttribute('type'), 'button'); assert.equal(sw.getAttribute('aria-checked'), 'false'); assert.equal(sw.getAttribute('aria-label'), '開')
    assert.ok(t.find('.asn-switch-track[aria-hidden=true] .asn-switch-knob'), '軌道與旋鈕不朗讀')
    await t.trigger(sw, 'click')
    assert.deepEqual(t.emitted('change'), [[true]]); assert.deepEqual(t.emitted('update:modelValue'), [[true]])
  } finally { t.unmount() }
  const on = mountComponent(AsnToggle, { modelValue: true, label: '開', note: '一行說明' })
  try {
    await settle(on)
    assert.equal(on.find('button').getAttribute('aria-checked'), 'true'); assert.ok(on.find('.asn-switch.is-on'))
    assert.equal(on.find('.asn-switch-sub').textContent, '一行說明')
    await on.trigger(on.find('button'), 'click')
    assert.deepEqual(on.emitted('change'), [[false]], '開著按一下送 false')
  } finally { on.unmount() }
  const off = mountComponent(AsnToggle, { modelValue: false, label: '開', disabled: true })
  try {
    await settle(off)
    assert.equal(off.find('button').disabled, true, '沒作用時變灰（原生 disabled），不是藏起來')
    await off.trigger(off.find('button'), 'click')
    assert.deepEqual(off.emitted('change'), [], '變灰時按了不送')
  } finally { off.unmount() }
  const s = mountComponent(AsnSelect, { modelValue: 'a', options: [{ value: 'a', label: '甲' }, { value: 2, label: '乙' }] })
  try {
    await settle(s)
    await s.trigger(s.find('select'), 'change', { value: '2' })
    assert.deepEqual(s.emitted('change'), [['2']], '值一律是字串')
  } finally { s.unmount() }
  const x = mountComponent(AsnText, { modelValue: '', enterkeyhint: 'send', inputmode: 'numeric', maxlength: 5 })
  try {
    await settle(x)
    const inp = x.find('input')
    assert.equal(inp.getAttribute('enterkeyhint'), 'send'); assert.equal(inp.getAttribute('inputmode'), 'numeric'); assert.equal(inp.getAttribute('maxlength'), '5')
    await x.trigger(inp, 'input', { value: '12' }); assert.deepEqual(x.emitted('update:modelValue'), [['12']])
    assert.equal(x.emitted('change').length, 0, '還沒確認就不送 change')
    inp.focus(); assert.ok(x.document.activeElement === inp, '聚焦後焦點在輸入框')
    await x.trigger(inp, 'keydown', { key: 'Enter' })
    assert.ok(x.document.activeElement !== inp, '按 Enter 後失焦')
  } finally { x.unmount() }
  const b = mountComponent(AsnPartButton, { state: 'busy' }, { slots: { default: () => '走' } })
  try {
    await settle(b)
    await b.trigger(b.find('button'), 'click'); assert.equal(b.emitted('click').length, 0, '切換中的按鈕不送 click')
  } finally { b.unmount() }
  assert.deepEqual(selectOptions([{ value: 1, label: 'a' }, { label: 'x' }, null, { value: 'k', label: 3 }]), [{ value: '1', label: 'a' }])
  assert.ok(UI_KIT.AsnButton, '共用按鈕仍由 ui-kit 提供')
})

test('1763-2 組字中按 Enter 不失焦；組完字再按 Enter 才失焦', async () => {
  const x = mountComponent(PARTS_U1.AsnText, { modelValue: '' })
  try {
    await settle(x)
    const inp = x.find('input')
    inp.focus()
    await x.trigger(inp, 'keydown', { key: 'Enter', isComposing: true })
    assert.ok(x.document.activeElement === inp, '輸入法還在選字時按 Enter，焦點要留在輸入框')
    await x.trigger(inp, 'keydown', { key: 'Enter' })
    assert.ok(x.document.activeElement !== inp, '組完字按 Enter 才失焦')
  } finally { x.unmount() }
})

test('1763-2 開關與下拉：上層沒接受新值就彈回原值，接受了就留著', async () => {
  const { AsnToggle, AsnSelect } = PARTS_U1
  const opts = [{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }]
  const t = mountComponent(AsnToggle, { modelValue: false, label: '開' })
  try {
    await settle(t)
    const chk = t.find('input')
    await t.trigger(chk, 'change', { checked: true })
    await settle(t)
    assert.deepEqual(t.emitted('change'), [[true]])
    assert.equal(chk.checked, false, '上層沒改 modelValue，勾選要彈回沒勾')
  } finally { t.unmount() }
  const s = mountComponent(AsnSelect, { modelValue: 'a', options: opts })
  try {
    await settle(s)
    const sel = s.find('select')
    await s.trigger(sel, 'change', { value: 'b' })
    await settle(s)
    assert.deepEqual(s.emitted('change'), [['b']])
    assert.equal(sel.value, 'a', '上層沒改 modelValue，下拉要彈回原本的選項')
  } finally { s.unmount() }
  const Host = {
    components: { AsnToggle, AsnSelect },
    setup() { const { ref } = globalThis.Vue; return { on: ref(false), pick: ref('a'), opts } },
    template: `<div><asn-toggle v-model="on"></asn-toggle><asn-select v-model="pick" :options="opts"></asn-select><b class="st">{{ on }}-{{ pick }}</b></div>`,
  }
  const h = mountComponent(Host)
  try {
    await settle(h)
    await h.trigger(h.find('input'), 'change', { checked: true })
    await h.trigger(h.find('select'), 'change', { value: 'b' })
    await settle(h)
    assert.equal(h.find('.st').textContent, 'true-b', '上層接受了新值')
    assert.equal(h.find('input').checked, true, '接受了就不彈回')
    assert.equal(h.find('select').value, 'b', '接受了就不彈回')
  } finally { h.unmount() }
})

test('#2425 AsnNote 只有一份：F2 轉出的就是共用元件，parts.css 沒有自己的 .asn-note 規則', () => {
  assert.equal(PARTS_U1.AsnNote, UI_KIT.AsnNote)
  assert.doesNotMatch(read('../../ui/parts/setting-parts.mjs'), /name:\s*'AsnNote'/)
})

// ---- 尺寸：--asn-hit ----
const ruleOf = sel => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const mt = CSS.match(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`))
  assert.ok(mt, `parts.css 找不到規則 ${sel}`)
  return mt[1]
}
const hitOf = body => (body.match(/--asn-hit\s*:\s*([^;}\s]+)/) || [])[1]

test('--asn-hit：指標 28px、觸控 44px；沒設 data-input 時照指標', () => {
  assert.equal(hitOf(ruleOf(':root[data-input="touch"]')), '44px')
  assert.equal(hitOf(ruleOf(':root[data-input="pointer"]')), '28px')
  assert.equal(hitOf(ruleOf(':root')), '28px')
  assert.equal(ATTRS_ANDROID.input, 'touch'); assert.equal(ATTRS_DESKTOP.input, 'pointer')
  assert.equal(ATTRS_ANDROID.layout, 'stack'); assert.equal(ATTRS_DESKTOP.layout, 'split')
})

// ---- 守門：零件規則不寫死顏色與尺寸 ----
// 去掉註解，再把 :root 開頭的 token 區塊拿掉；剩下的零件規則裡 var() 的預設值也算變數那一邊，先去掉
const partRules = () => {
  const noComment = CSS.replace(/\/\*[\s\S]*?\*\//g, '')
  const noRoot = noComment.replace(/(?:^|\n)\s*:root[^{]*\{[^}]*\}/g, '\n')
  return noRoot.replace(/var\([^()]*\)/g, 'var()')
}
const COLOR_WORDS = /\b(?:white|black|red|blue|green|gray|grey|yellow|orange|purple|pink|silver|navy)\b/i

test('守門：parts.css 的零件規則沒有寫死顏色（#hex、rgb／hsl、顏色名稱），也沒有寫死的 px 尺寸', () => {
  const rules = partRules()
  assert.ok(rules.includes('.asn-card'), '掃描範圍要包含零件規則（否則守門是空的）')
  assert.deepEqual(rules.match(/#[0-9a-fA-F]{3,8}\b/g) || [], [], '寫死的 #hex 顏色')
  assert.deepEqual(rules.match(/\b(?:rgba?|hsla?)\s*\(/gi) || [], [], '寫死的 rgb／hsl 顏色')
  assert.deepEqual((rules.match(new RegExp(`:[^;{}]*${COLOR_WORDS.source}[^;{}]*;`, 'gi')) || []).filter(d => !/^\s*:\s*var/.test(d)), [], '寫死的顏色名稱')
  // 邊框粗細與焦點框用 1px／2px 以外的 px 一律要走變數
  assert.deepEqual((rules.match(/\b\d+(?:\.\d+)?px\b/g) || []).filter(v => v !== '1px' && v !== '2px'), [], '寫死的 px 尺寸')
})

test('守門的偵測是真的：塞一個字面顏色或 px 尺寸進零件規則會被抓到', () => {
  const bad = s => { const r = s.replace(/var\([^()]*\)/g, 'var()'); return /#[0-9a-fA-F]{3,8}\b/.test(r) || /\b(?:rgba?|hsla?)\s*\(/i.test(r) || /\b(?:[3-9]|\d{2,})px\b/.test(r) }
  assert.equal(bad('.x{color:#123456}'), true)
  assert.equal(bad('.x{color:rgb(1,2,3)}'), true)
  assert.equal(bad('.x{padding:7px}'), true)
  assert.equal(bad('.x{color:var(--asn-fg,#123456);padding:var(--asn-gap)}'), false, 'var 的預設值例外')
})

// ---- 守門：別名指到的變數在非根元素被改時，同一個選擇器上要重設別名（var() 在定義的元素上就算完，不會跟著往下改） ----
const blocks = css => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, sel, body]) => ({ sel: sel.trim(), props: new Set([...body.matchAll(/(--[\w-]+)\s*:/g)].map(x => x[1])) }))
const missingAliasResets = (partsCss, kitCss) => {
  const root = blocks(partsCss).find(b => b.sel === ':root')
  const aliases = [...partsCss.match(/:root\s*\{[^}]*\}/)[0].matchAll(/(--asn-[\w-]+)\s*:\s*var\(\s*(--[\w-]+)/g)].map(([, a, src]) => [a, src])
  assert.ok(root && aliases.length > 5, '要讀得到 parts.css :root 的別名（否則守門是空的）')
  const mine = blocks(partsCss)
  const miss = []
  for (const kb of blocks(kitCss)) {
    if (kb.sel === ':root') continue
    for (const [alias, src] of aliases) {
      if (!kb.props.has(src)) continue
      if (!mine.some(b => b.sel === kb.sel && b.props.has(alias))) miss.push(`${kb.sel} 改了 ${src}，但 parts.css 沒在 ${kb.sel} 重設 ${alias}`)
    }
  }
  return miss
}

test('守門：kit.css 在非根元素（例如手機 .m-body）改到的變數，parts.css 同一個選擇器也要重設對應的別名', () => {
  const kit = read('../../ui/themes/base/kit.css')
  assert.deepEqual(missingAliasResets(CSS, kit), [])
})

test('別名重設守門的偵測是真的：拿掉 .m-body 那一行會被抓到', () => {
  const kit = read('../../ui/themes/base/kit.css')
  const without = CSS.replace(/\n\.m-body\{[^}]*\}/, '')
  assert.notEqual(without, CSS, '前提：parts.css 有 .m-body 那一行')
  const miss = missingAliasResets(without, kit)
  assert.ok(miss.some(m => m.includes('--asn-fs')) && miss.some(m => m.includes('--asn-fs-s')), miss.join('\n'))
})

// ---- 守門：--asn-* 是別名，不是第二套值（#2398 二審） ----
// 只有這兩個是新的值（沒有既有變數可指）；其他每一個都必須是 var(--既有變數, Aero 後備值)
const OWN_VALUES = new Set(['--asn-hit', '--asn-check'])
const rootDecls = css => [...css.replace(/\/\*[\s\S]*?\*\//g, '').match(/(?:^|\n)\s*:root\s*\{([^}]*)\}/)[1].matchAll(/(--asn-[\w-]+)\s*:\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()])
const blockDecls = (css, sel) => {
  const b = blocks(css).find(x => x.sel === sel)
  if (!b) return []
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '').match(new RegExp(`(?:^|\\n)\\s*${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`))[1]
  return [...body.matchAll(/(--asn-[\w-]+)\s*:\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()])
}
const aliasProblems = (partsCss, knownVars) => {
  const bad = []
  const root = rootDecls(partsCss)
  const srcOf = new Map()
  for (const [k, v] of root) {
    if (OWN_VALUES.has(k)) continue
    const m = v.match(/^var\(\s*(--[\w-]+)\s*,[^()]*\)$/)
    if (!m) { bad.push(`:root 的 ${k} 不是 var(--既有變數, 後備值)：${v}`); continue }
    if (!knownVars.has(m[1])) bad.push(`:root 的 ${k} 指到 ${m[1]}，但 kit.css／style.css 沒有定義這個變數`)
    srcOf.set(k, m[1])
  }
  for (const [k, v] of blockDecls(partsCss, '.m-body')) {
    const m = v.match(/^var\(\s*(--[\w-]+)/)
    if (!srcOf.has(k)) bad.push(`.m-body 重設了 ${k}，但 :root 沒有這個別名`)
    else if (!m || m[1] !== srcOf.get(k)) bad.push(`.m-body 的 ${k} 指到 ${m ? m[1] : v}，跟 :root 的 ${srcOf.get(k)} 不一致`)
  }
  return { bad, count: srcOf.size }
}
const definedVars = () => new Set(['../../ui/themes/base/kit.css', '../../ui/themes/base/style.css'].flatMap(p => [...read(p).matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1])))

test('守門：parts.css 的 --asn-*（--asn-hit、--asn-check 以外）都是既有變數的別名；.m-body 重設的來源跟 :root 一致', () => {
  const { bad, count } = aliasProblems(CSS, definedVars())
  assert.ok(count >= 10, `前提：要讀得到 :root 的別名（只讀到 ${count} 個）`)
  assert.deepEqual(bad, [])
})

test('別名守門的偵測是真的：改成字面值、指到不存在的變數、.m-body 指到別的來源，都會被抓到', () => {
  const known = definedVars()
  const lit = CSS.replace('--asn-fg:var(--fg,#1d2733)', '--asn-fg:#1d2733')
  assert.notEqual(lit, CSS, '前提：替換有發生')
  assert.ok(aliasProblems(lit, known).bad.some(b => b.includes('--asn-fg')), '字面值要被抓到')
  const ghost = CSS.replace('--asn-line:var(--line,', '--asn-line:var(--no-such-var,')
  assert.notEqual(ghost, CSS)
  assert.ok(aliasProblems(ghost, known).bad.some(b => b.includes('--no-such-var')), '不存在的來源要被抓到')
  const drift = CSS.replace('.m-body{--asn-fs:var(--fs-2,', '.m-body{--asn-fs:var(--fs-3,')
  assert.notEqual(drift, CSS)
  assert.ok(aliasProblems(drift, known).bad.some(b => b.includes('不一致')), '.m-body 來源不一致要被抓到')
})

// ---- 不改變現有畫面 ----
test('data-input／data-layout：現有樣式沒有任何選擇器用到；parts.css 沒有被任何頁面載入', () => {
  // 搬進 themes/<組>/、pages/<頁>/ 後（#2479 畫面批）：搬前掃 ui/ 根上的 .css 與 .html（17 個），現在是 themes/<組>/ 裡的 .css（7 個）與 pages/<頁>/ 裡跟頁同名的 .html（10 個）
  const dir = new URL('../../ui/', import.meta.url)
  const rootFiles = [...fs.readdirSync(new URL('themes/', dir), { withFileTypes: true }).filter(e => e.isDirectory()).flatMap(e => fs.readdirSync(new URL(`themes/${e.name}/`, dir)).filter(f => f.endsWith('.css')).map(f => `themes/${e.name}/${f}`)), ...fs.readdirSync(new URL('pages/', dir)).map(p => `pages/${p}/${p}.html`)]
  for (const f of rootFiles) {
    const s = fs.readFileSync(new URL(f, dir), 'utf8')
    assert.ok(!/data-input|data-layout/.test(s), `${f} 用到了 data-input／data-layout`)
    assert.ok(!/parts\.css/.test(s), `${f} 載入了 parts.css（F2 還不該有頁面使用）`)
  }
  // 入口只加屬性：list.js 依平台（current-shell），panel.js 設電腦值，m.js 設手機值
  for (const [f, name] of [['pages/list/list.js', 'attrs'], ['pages/panel/panel.js', 'ATTRS_DESKTOP'], ['pages/m/m.js', 'ATTRS_ANDROID']]) {
    assert.match(jsSource(`ui/${f}`), new RegExp(`applyPlatformAttrs\\(document\\.documentElement, ${name}\\)`), f)
  }
})

test('applyPlatformAttrs：不合法的值不寫', () => {
  const m = mountComponent({ template: '<i></i>' }, {})
  try {
    const root = m.document.createElement('html')
    applyPlatformAttrs(root, { input: 'mouse', layout: 'grid' })
    assert.equal(root.getAttribute('data-input'), null); assert.equal(root.getAttribute('data-layout'), null)
    applyPlatformAttrs(root, { input: 'touch', layout: 'stack' })
    assert.equal(root.getAttribute('data-input'), 'touch'); assert.equal(root.getAttribute('data-layout'), 'stack')
    applyPlatformAttrs(null, ATTRS_WEB)
  } finally { m.unmount() }
})
