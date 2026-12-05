// #2708 用量列（續）：欄寬固定、停住提示、設計稿色碼與尺寸、結果提示、手機設定與選單。與 usage-bar-2708.test.mjs 同一組假資料，另開一檔是因為單檔測試上限 500 行。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { UsageBar, UsageSheet } from '../../ui/lib/usage/usage-bar.mjs'
import { usageView } from '../../ui/lib/usage/usage-model.mjs'
import { AsnLookPanel } from '../../ui/parts/look-panel.mjs'
import { currentResult, dismissResult } from '../../ui/lib/core/ui-kit.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { styleCss } from '../helpers/ui-css.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const MODERN = read('ui/themes/modern/modern.css'), LINE = read('ui/themes/line/line.css'), MOBILE = read('ui/themes/base/mobile.css')
const MAIL = 'x@example.test'
const U = (o = {}) => ({ has: true, account: null, ctxPct: null, compact: 2, compactLimit: 4, tokens: { total: 1_680_000, here: 410_000, before: 1_270_000, sub: 90_000, cacheRead: 37_770_000 }, ageSec: 60, device: '工作機', calc: 'idle', calcError: '', ...o })
const F = (o = {}, u = U()) => ({ id: 'M1/p1', node: 'M1', agent: 'a', nick: 'a', engine: 'claude', status: 'idle', contextPct: 62, partnerId: 'p_' + 'a'.repeat(20), usage: u, ...o })
const view = (f = F(), o = {}) => usageView(f, { account: { vendor: 'claude', email: MAIL }, ...o })

// ---- 欄寬固定（#2708 擁有者：「他們的寬看看能不能固定一下」）：每欄固定寬度、列與列對齊、狀態改變不跳動 ----
const cols = m => ['.usage-ctx', '.usage-compact', '.usage-tokens', '.usage-recalc'].map(sel => !!m.find(sel))
const STATES = {
  閒著: view(), 資料太舊: view(F({}, U({ ageSec: 7200 }))), 計算中: view(F(), { local: { running: true, error: '' } }),
  快滿: view(F({ contextPct: 91 }, U({ compact: 3 }))), 失敗: view(F({}, U({ calc: 'failed', calcError: 'x' }))), 非本機: view(F(), { isLocal: false }),
  次數未知: view(F({}, U({ compact: null, compactLimit: null }))), 百分比未知: view(F({ contextPct: null }, U({ ctxPct: null }))),
}

test('欄寬固定：各狀態（閒著、太舊、計算中、快滿、失敗、非本機、次數未知、百分比未知）四欄一個都不少，右側欄不被失敗文字擠掉', () => {
  for (const phone of [false, true]) for (const [name, v] of Object.entries(STATES)) {
    const m = mountComponent(UsageBar, { view: v, phone })
    try { assert.deepEqual(cols(m), [true, true, true, true], `${phone ? '手機' : '電腦'}「${name}」每一欄都要在原位`) } finally { m.unmount() }
  }
})

test('欄寬固定：沒資料的欄放「—」或淡色空槽佔位；計算中不顯示數字但欄位仍在', () => {
  const unk = mountComponent(UsageBar, { view: STATES.百分比未知 }), run = mountComponent(UsageBar, { view: STATES.計算中 }), bad = mountComponent(UsageBar, { view: STATES.失敗 }), ck = mountComponent(UsageBar, { view: STATES.次數未知 })
  try {
    assert.equal(unk.find('.usage-ctx .usage-ph').textContent, '—'); assert.ok(unk.find('.usage-ctx .usage-meter.is-pending'), '條位置是淡色空條')
    assert.equal(ck.find('.usage-compact b').textContent, '—')
    assert.ok(run.find('.usage-tokens .usage-meter.is-pending'), '計算中 token 位置是淡色空槽'); assert.equal(run.find('.usage-tokens b'), null)
  } finally { unk.unmount(); run.unmount(); bad.unmount(); ck.unmount() }
})

test('欄寬固定：失敗時右側各欄原位不動、數字保留，條上沒有紅字（電腦、手機同）', () => {
  for (const phone of [false, true]) {
    const bad = mountComponent(UsageBar, { view: STATES.失敗, phone }), ok = mountComponent(UsageBar, { view: STATES.閒著, phone })
    try {
      const names = m => [...m.find('.usage-bar').children].map(e => e.className.split(' ').slice(0, 2).join(' '))
      assert.deepEqual(names(bad), names(ok), '失敗與閒著的欄一模一樣'); assert.equal(bad.find('.usage-bad'), null)
      assert.equal(bad.find('.usage-tokens b').textContent, ok.find('.usage-tokens b').textContent)
    } finally { bad.unmount(); ok.unmount() }
  }
})

test('欄寬固定：樣式原文——各欄都有固定寬度宣告、帳號欄彈性＋省略號、失敗原因佔帳號格、手機各欄固定寬（拿掉就紅）', () => {
  const base = styleCss().replace(/\s+/g, ' '), css = MOBILE.replace(/\s+/g, ' ')
  assert.match(base, /\.usage-bar\{--usage-ic:15px;--usage-in:5px;--usage-w-meter:96px;--usage-w-pct:4ch;--usage-w-compact:34px;--usage-w-tokens:10ch;/)
  assert.match(base, /\.usage-ctx\{width:calc\(/); assert.match(base, /\.usage-ctx b\{flex:none;width:var\(--usage-w-pct\);text-align:right\}/)
  assert.match(base, /\.usage-compact\{width:calc\(/); assert.match(base, /\.usage-tokens\{width:calc\(/)
  assert.match(base, /\.usage-recalc\{[^}]*flex:none[^}]*width:24px;height:24px/)
  assert.match(base, /\.usage-acct\{[^}]*flex:1 1 0;min-width:0/); assert.match(base, /\.usage-mail\{overflow:hidden;text-overflow:ellipsis/)
  assert.doesNotMatch(base, /usage-bad-desk/)
  assert.match(base, /\.usage-compact b\{[^}]*padding:0;border:0/, '一般狀態數字貼圖示（設計稿 5px），沒有內縮'); assert.match(base, /\.usage-compact\.is-hot b\{padding:0 7px;border:1px solid transparent;line-height:16px;/, '膠囊高＝行高 16＋框 2＝18（設計稿 line-height:18、無框）'); assert.match(base, /\.usage-compact\.is-hot b\{padding:0 7px;border:1px solid transparent;/, '到上限的膠囊內縮 8（框 1＋內距 7）＝設計稿 padding:0 8px；欄位寬度由 .usage-compact 固定，亮不亮右邊的欄位都不動')
  assert.match(base, /\.usage-tokens>\.usage-meter\.is-pending\{width:34px;height:9px/, '計算中累積欄只放一小段灰膠囊，不是會伸展的灰條')
  assert.match(css, /\.m-body \.usage-bar\{[^}]*--usage-w-compact:34px;--usage-w-tokens:10ch/); assert.match(css, /\.m-body \.usage-ctx\{flex:1 1 0;width:auto;min-width:112px\}/)
  assert.doesNotMatch(css, /\.usage-tokens\{flex:0 1 auto/, '手機累積欄不隨內容伸縮')
})

// ---- 設計稿畫法（#2708 擁有者質疑「畫面沒照設計稿」）----
test('停住提示（電腦）：黑底圓角提示框，元件用 aria-describedby 指向它、不用原生 title；手機沒有提示框、保留 title', () => {
  const d = mountComponent(UsageBar, { view: STATES.快滿 }), p = mountComponent(UsageBar, { view: STATES.快滿, phone: true })
  try {
    const c = d.find('.usage-compact'), tip = d.find('.usage-compact .usage-hover')
    assert.equal(tip.getAttribute('role'), 'tooltip'); assert.equal(c.getAttribute('aria-describedby'), tip.getAttribute('id')); assert.equal(c.getAttribute('title'), null)
    const rc = d.find('.usage-recalc'); assert.equal(rc.getAttribute('aria-describedby'), d.find('.usage-recalc .usage-hover').getAttribute('id')); assert.equal(rc.getAttribute('title'), null)
    assert.equal(p.find('.usage-hover'), null); assert.equal(p.find('.usage-compact').getAttribute('title'), '已壓縮 3 次，請交接')
    const base = styleCss().replace(/\s+/g, ' ')
    assert.match(base, /\.usage-hover\{display:none;position:absolute;[^}]*border-radius:6px;background:var\(--usage-hover-bg\)/); assert.match(base, /--usage-hover-bg:#2b2f36/)
    assert.match(base, /\.usage-hover::after\{[^}]*border-top-color:var\(--usage-hover-bg\)/, '箭頭朝下指向元件')
    assert.match(base, /\.usage-item:hover>\.usage-hover,[^{]*focus-within>\.usage-hover[^{]*\{display:block\}/, '滑鼠停住或聚焦才出現')
  } finally { d.unmount(); p.unmount() }
})

test('沒有用量資料那一列：電腦左邊一定有帳號那一格（查不到寫「帳號不明」，Codex 用終端機圖示）、右邊「無用量資料」', () => {
  const codex = usageView(F({ engine: 'codex' }))   // 沒給帳號
  assert.deepEqual(codex.account, { vendor: 'codex', email: '帳號不明', unknown: true })
  const d = mountComponent(UsageBar, { view: codex })
  try {
    assert.ok(d.find('.usage-acct .usage-ic-vendor')); assert.equal(d.find('.usage-mail').textContent, '帳號不明'); assert.ok(d.find('.usage-none'))
    const kids = [...d.find('.usage-bar').children].map(e => e.className.split(' ')[0]); assert.ok(kids.indexOf('usage-acct') < kids.indexOf('usage-none'))
  } finally { d.unmount() }
  assert.equal(usageView(F({ engine: 'codex' }), { account: { vendor: 'codex', email: MAIL } }).account.email, MAIL, '查得到就放信箱')
})

// ---- 設計稿色碼與尺寸（asn佩驗收差異表 #3、8、10～21、24、27、33）----
test('設計稿色碼：三外觀的長條、琥珀膠囊、重新計算鈕、小黃點、Claude 圖示、條底色都用設計稿值（拿掉就紅）', () => {
  const base = styleCss(), css = f => f.replace(/\s+/g, ' ')
  assert.match(base, /--usage-claude:#b8532f/); assert.match(base, /--usage-dot:#d98c00/)
  assert.match(base, /--usage-ok:#2f9a1a;--usage-ok-trk:#d3e8cc;--usage-warn:#d98c00;--usage-warn-trk:#f8e2b8;--usage-bad:#c9302b;--usage-bad-trk:#f2cdcb/)
  assert.match(base, /--usage-hot-bg:#fbe8c6;--usage-hot-fg:#7a4d00/); assert.match(base, /--usage-bar-bg:linear-gradient\(#f6faff,#e2edf9\)/)
  assert.match(base, /--usage-btn-bg:linear-gradient\(#fdfeff 0 45%,#dfeaf6 50%,#eaf2fb\);--usage-btn-bd:#7a9ec4/)
  assert.match(base, /--usage-btnw-bd:#c98a12/)
  assert.match(css(MODERN), /--usage-ok:#2f8a5c;--usage-ok-trk:#d9ece2;--usage-btnw-bg:#fbf0d8;--usage-btnw-bd:#d9a63a;[^}]*--usage-warn:#d79a1e;--usage-warn-trk:#f4e6c8;--usage-bad:#c4463d;--usage-bad-trk:#f1d6d3;--usage-hot-bg:#f6e9cf/)
  assert.match(css(LINE), /--usage-ok:#17803f;--usage-ok-trk:#d4ecdc;--usage-btnw-bg:#fbf0d8;--usage-btnw-bd:#d9a63a/)
  assert.match(css(MODERN), /--usage-rb:999px/); assert.match(css(LINE), /--usage-rb:999px/); assert.match(base, /--usage-rb:3px/)
  const b = base.replace(/\s+/g, ' ')
  assert.match(b, /\.usage-strip\{[^}]*min-height:32px;padding:0 12px/); assert.match(b, /\.usage-bar\{[^}]*gap:14px[^}]*min-height:32px/)
  assert.match(b, /\.usage-recalc\{[^}]*width:24px;height:24px/); assert.match(b, /\.usage-ic\{[^}]*width:var\(--usage-ic\)/); assert.match(b, /\.usage-bar\{--usage-ic:15px/)
  assert.match(b, /\.usage-acct \.usage-ic-claude\{color:var\(--usage-claude\)\}/)
  assert.match(b, /\.usage-meter\.tone-mid\{background:var\(--usage-warn-trk\)\}/, '軌道跟著色階變淡')
  assert.match(b, /\.usage-compact\.is-hot \.usage-ic\{color:var\(--usage-hot-fg\)\}/, '到了自動交接那一輪，圖示一起變色')
  assert.match(b, /\.usage-dot\{[^}]*width:9px;height:9px[^}]*border:1\.5px solid var\(--panel\)/)
  assert.match(b, /\.usage-recalc\[aria-disabled="true"\]\{background:var\(--usage-btno-bg\)/, '變灰是灰底，不是變淡')
  assert.match(b, /\.usage-pop\{[^}]*width:230px[^}]*border-radius:var\(--usage-pop-r\)/); assert.match(b, /\.usage-pop::after\{/); assert.match(b, /\.usage-pop \.usage-row\{line-height:24px\}/)
  assert.doesNotMatch(b, /usage-bubble/, '另開的就地說明泡泡拿掉了，灰鈕說明改走共用的結果提示')
})

test('燒橘 Claude 圖示、抽屜頂端把手、抽屜字級列高照設計稿；不畫子代理；還沒到自動交接那一輪，抽屜沒有「請交接」', () => {
  const hot = view(F({ contextPct: 91 }, U({ compact: 3 }))), s = mountComponent(UsageSheet, { view: hot }), plain = mountComponent(UsageSheet, { view: view() })
  try {
    assert.ok(s.find('.usage-sheet-grip')); assert.doesNotMatch(s.find('.usage-sheet').textContent, /子代理/); assert.equal(plain.find('.usage-sheet-hot'), null); assert.doesNotMatch(plain.find('.usage-sheet').textContent, /請交接/)
    assert.deepEqual(s.findAll('.usage-sheet .usage-row span').map(e => e.textContent), ['這位夥伴合計', '本視窗', '之前的視窗'])
    const M = MOBILE.replace(/\s+/g, ' ')
    assert.match(M, /\.usage-sheet-grip\{[^}]*width:36px;height:4px/); assert.match(M, /\.usage-sheet-acct \.usage-ic-claude\{color:var\(--usage-claude\)\}/)
    assert.match(M, /\.usage-sheet-recalc\{[^}]*background:var\(--usage-btn-bg\)/)
    assert.match(M, /\.usage-menu-item\{min-height:44px;/)
    assert.match(M, /\.usage-sheet \.usage-row\{[^}]*min-height:24px[^}]*font-size:12\.5px/); assert.match(M, /\.usage-sheet-recalc\{[^}]*min-height:44px[^}]*font-size:13\.5px/, '只有重新計算鈕保留 44 觸控目標')
  } finally { s.unmount(); plain.unmount() }
})

test('手機頁：「⋯」選單的「用量」排第一項、用錢幣圖示；設定→外觀的開關列是卡片內一列（圖示＋標題說明＋勾選框），說明用設計稿短句', () => {
  const html = read('ui/pages/m/m.html')
  const menu = html.slice(html.indexOf(`v-if="ops.phase === 'menu'"`)), iUsage = menu.indexOf('usageMenuShown'), iPin = menu.indexOf('@click="pickPin"')
  assert.ok(iUsage > 0 && iUsage < iPin, '用量在最上面'); assert.match(menu.slice(iUsage, iUsage + 300), /name="coin"/)
  const m = mountComponent(AsnLookPanel, { items: [{ key: 'skin' }], skin: 'aero', layout: 'stack', usageBar: true })
  try {
    assert.ok(m.find('.asn-look-usage .asn-look-usage-row .asn-look-usage-ic svg')); assert.match(m.find('.asn-look-usage-txt').textContent, /對話底部顯示用量列關掉後從「⋯」→「用量」查看/)
    assert.ok(m.find('.asn-look-usage-row input[type=checkbox]'))
    assert.match(MOBILE.replace(/\s+/g, ' '), /\.asn-look-usage-row\{[^}]*min-height:60px/); assert.match(MOBILE, /\.asn-look-usage-ic\{[^}]*width:30px;height:30px/)
  } finally { m.unmount() }
})

test('累積 token 數字貼著圖示（靠左），欄寬固定不變；手機設定外觀三選一：單一卡片、三列各 48、名稱靠左、圓鈕靠右、分隔線', () => {
  const b = styleCss().replace(/\s+/g, ' '), M = MOBILE.replace(/\s+/g, ' ')
  assert.match(b, /\.usage-tokens>b,\.usage-tokens>\.usage-ph\{[^}]*text-align:left\}/); assert.match(b, /\.usage-tokens\{width:calc\(/)
  assert.match(M, /\.m-form\.skin-pick\.is-stack\{gap:0;padding:0;overflow:hidden;align-items:stretch\}/)
  assert.match(M, /\.m-form\.skin-pick\.is-stack \.skin-opt\{[^}]*justify-content:space-between[^}]*min-height:48px[^}]*border-bottom:1px solid var\(--line\)/)
  assert.match(M, /\.m-form\.skin-pick\.is-stack \.skin-opt input\{order:2\}/); assert.match(M, /\.m-form\.skin-pick\.is-stack \.skin-mini\{display:none\}/)
  assert.doesNotMatch(M, /(^|[ }])\.m-form \.skin-opt:last-child/, '只動手機外觀頁，不碰別處共用規則')
})

test('灰鈕有說明：電腦停住出黑底提示框；手機按一下用結果提示說同一句（非本機「要在這位夥伴所在的電腦上才能重新計算」、計算中「計算中…」）', async () => {
  const remote = mountComponent(UsageBar, { view: STATES.非本機 }), run = mountComponent(UsageBar, { view: STATES.計算中 })
  try {
    assert.equal(remote.find('.usage-recalc .usage-hover').textContent, '要在這位夥伴所在的電腦上才能重新計算'); assert.equal(run.find('.usage-recalc .usage-hover').textContent, '計算中…')
  } finally { remote.unmount(); run.unmount() }
  for (const [name, kind, text] of [['非本機', 'ok', '要在這位夥伴所在的電腦上才能重新計算'], ['計算中', 'ok', '計算中…']]) {
    dismissResult()
    const ph = mountComponent(UsageBar, { view: STATES[name], phone: true })
    try {
      await ph.trigger(ph.find('.usage-recalc'), 'click')
      assert.deepEqual([currentResult().kind, currentResult().text, currentResult().at], [kind, text, 'chat'], `${name}：按一下灰鈕就看得到說明（結果提示，位置同重新計算失敗：訊息區下緣）`)
      assert.equal((ph.emitted('open') ?? []).length, 0, `${name}：按重新計算鈕不同時升起抽屜`); assert.equal((ph.emitted('recalc') ?? []).length, 0)
      assert.equal(ph.find('.usage-bubble'), null, '不另開泡泡')
      assert.equal(ph.find('.usage-recalc').getAttribute('aria-disabled'), 'true', '用 aria-disabled，不是 disabled：停用的按鈕收不到點擊就沒有說明')
      assert.equal(ph.find('.usage-recalc').getAttribute('disabled'), null)
    } finally { ph.unmount(); dismissResult() }
  }
  const ok = mountComponent(UsageBar, { view: STATES.閒著, phone: true })
  try { dismissResult(); await ok.trigger(ok.find('.usage-recalc'), 'click'); assert.equal(currentResult().text, '', '能按的重新計算不出說明（照常發 recalc）'); assert.equal(ok.emitted('recalc').length, 1) } finally { ok.unmount() }
})

test('手機抽屜：非本機時重新計算鈕上方留同一句（鈕下方沒有）；本機與計算中沒有這一句；鈕高 44', () => {
  const sentence = '要在這位夥伴所在的電腦上才能重新計算'
  const kidsOf = v => { const m = mountComponent(UsageSheet, { view: v }); try { return [...m.find('.usage-sheet').children].map(e => `${e.className.split(' ')[0]}:${e.textContent}`) } finally { m.unmount() } }
  for (const v of [STATES.非本機, view(F({}, U({ ageSec: 3 * 3600 })), { isLocal: false })]) {
    const kids = kidsOf(v), at = kids.findIndex(k => k.startsWith('usage-sheet-small:') && k.endsWith(sentence)), btn = kids.findIndex(k => k.startsWith('usage-sheet-recalc:'))
    assert.ok(at >= 0, kids.join('｜')); assert.equal(at, btn - 1, '那一句緊貼在重新計算鈕正上方'); assert.equal(kids.length - 1, btn, '鈕是最後一個，下面沒有再放一句')
  }
  for (const v of [STATES.閒著, STATES.計算中, STATES.資料太舊]) assert.doesNotMatch(kidsOf(v).join('｜'), new RegExp(sentence))
  assert.match(kidsOf(STATES.計算中).join('｜'), /usage-sheet-small:計算中…/, '計算中那一句本來就在抽屜上方')
  assert.match(MOBILE.replace(/\s+/g, ' '), /\.usage-sheet-recalc\{[^}]*min-height:44px/); assert.match(MOBILE.replace(/\s+/g, ' '), /\.m-body \.usage-recalc\{width:44px;height:44px/)
})

test('手機抽屜列距照設計稿：沒有 flex gap（gap 會讓每列多 8px）；把手下 10、帳號下 8、標題下 4、列高 24、說明字上方一條線且上下各 6、按鈕上 12、面板上內距 10 圓角 18', () => {
  const M = MOBILE.replace(/\s+/g, ' ')
  const rule = sel => { const m = new RegExp(sel.replace(/[.[\]]/g, '\\$&') + '\\{([^}]*)\\}').exec(M); assert.ok(m, sel + ' 沒有規則'); return m[1] }
  assert.doesNotMatch(rule('.usage-sheet'), /gap:/, '抽屜不用 gap')
  assert.match(rule('.usage-sheet-grip'), /margin:0 auto 10px/); assert.match(rule('.usage-sheet-h'), /margin:0 0 4px/)
  assert.match(rule('.usage-sheet-acct,.usage-sheet-none'), /margin:0 0 var\(--sp-2\)/, '帳號下 8')
  assert.match(M, /\.usage-sheet \.usage-row\{[^}]*min-height:24px;line-height:24px/)
  const note = rule('.usage-sheet-foot'); assert.match(note, /margin:6px 0 0/); assert.match(note, /padding-top:6px/); assert.match(note, /border-top:1px solid var\(--line\)/)
  assert.match(rule('.usage-sheet-recalc'), /margin-top:12px/); assert.match(M, /\.m-ops-panel\.usage-panel\{padding-top:10px;border-radius:18px 18px 0 0\}/)
  assert.match(read('ui/pages/m/m.html'), /class="m-ops-panel usage-panel"/)
  const s = mountComponent(UsageSheet, { view: view() })
  try { assert.match(s.find('.usage-sheet-foot').textContent, /不含重複讀取/, '說明字用 usage-sheet-foot（設計稿的樣式）') } finally { s.unmount() }
})

test('手機抽屜：到了自動交接那一輪（已壓縮 N-1 次起）才多一行「已壓縮 N 次，請交接」，緊貼在重新計算鈕上方、琥珀底一行；字與電腦停住提示同一句、不另寫字串', () => {
  const kidsOf = v => { const m = mountComponent(UsageSheet, { view: v }); try { return [...m.find('.usage-sheet').children].map(e => `${e.className.split(' ').join('.')}:${e.textContent}`) } finally { m.unmount() } }
  const sentence = '已壓縮 3 次，請交接', hot = STATES.快滿
  const kids = kidsOf(hot), at = kids.findIndex(k => k === `usage-sheet-small.usage-sheet-hot:${sentence}`), btn = kids.findIndex(k => k.startsWith('usage-sheet-recalc'))
  assert.ok(at >= 0, kids.join('｜')); assert.equal(at, btn - 1, '緊貼在重新計算鈕正上方'); assert.equal(kids.length - 1, btn, '鈕下面沒有別的行'); assert.equal(kids.filter(k => k.includes('請交接')).length, 1, '只出現一次、一行')
  const desk = mountComponent(UsageBar, { view: hot })
  try { assert.equal(desk.find('.usage-compact .usage-hover').textContent, sentence, '電腦停住提示是同一句') } finally { desk.unmount() }
  // 與資料太舊、非本機同時出現：太舊在上、請交接在中、非本機的說明最貼近鈕
  const all = kidsOf(view(F({ contextPct: 91 }, U({ compact: 3, ageSec: 3 * 3600 })), { isLocal: false })).map(k => k.split(':')[0])
  const order = ['usage-sheet-small', 'usage-sheet-small.usage-sheet-hot', 'usage-sheet-small', 'usage-sheet-recalc']
  assert.deepEqual(all.slice(-4).map((k, i) => (i === 3 ? 'usage-sheet-recalc' : k)), order, `太舊→請交接→非本機說明→鈕：${all.join('｜')}`)
  for (const [name, v] of Object.entries({ 還沒到那一輪: STATES.閒著, 次數未知: STATES.次數未知, 計算中: STATES.計算中 })) assert.doesNotMatch(kidsOf(v).join('｜'), /請交接/, `${name}沒有這一行`)
  assert.doesNotMatch(kidsOf(view(F({ engine: 'codex' }, null))).join('｜'), /請交接/, '沒有用量資料（Codex 等）沒有這一行')
  const M = MOBILE.replace(/\s+/g, ' ')
  assert.match(M, /\.usage-sheet-hot\{[^}]*background:var\(--usage-hot-bg\);color:var\(--usage-hot-fg\)/, '琥珀底，與條上的壓縮數字同色')
  assert.doesNotMatch(read('ui/lib/usage/usage-bar.mjs').replace(/\/\/[^\n]*/g, ''), /請交接/, '字串只放在 usage-model.mjs 一處，抽屜讀 view.compact.title')
})

test('鍵盤聚焦（Tab）：內容用量、壓縮次數、累積 token、重新計算鈕都能 Tab 到，提示框跟滑鼠停住同一份樣式、開在上方不蓋住按鈕與數字、焦點框沒被拿掉（拿掉就紅）', () => {
  const d = mountComponent(UsageBar, { view: view() })
  try {
    for (const sel of ['.usage-ctx', '.usage-compact', '.usage-tokens']) assert.equal(d.find(sel).getAttribute('tabindex'), '0', `${sel} 要能用 Tab 停上去`)
    const rc = d.find('.usage-recalc'); assert.equal(rc.tagName, 'BUTTON', '原生按鈕本來就能 Tab'); assert.equal(rc.getAttribute('disabled'), null, '變灰用 aria-disabled，不用 disabled（停用的按鈕 Tab 不到、也收不到點擊）')
    for (const sel of ['.usage-ctx', '.usage-compact', '.usage-recalc']) assert.ok(d.find(`${sel} .usage-hover`), `${sel} 的提示框存在`)
    assert.ok(d.find('.usage-tokens .usage-pop'))
  } finally { d.unmount() }
  const base = styleCss().replace(/\s+/g, ' ')
  // 每一條「停住就顯示」的選擇器，都要有同一個目標的聚焦版本（同一條規則裡），而且四個提示框的目標一個不少
  const shows = [...base.matchAll(/([^{}]+)\{display:(?:block|flex)\}/g)].map(x => x[1].trim()).filter(sel => /\.usage-(hover|pop)\b/.test(sel))
  const norm = sel => sel.replace(/:(hover|focus-within|focus-visible|focus)\b/g, '')
  const hoverBases = [], focusBases = []
  for (const group of shows) for (const sel of group.split(',').map(x => x.trim())) { (/:hover\b/.test(sel) ? hoverBases : /:focus/.test(sel) ? focusBases : []).push(norm(sel)) }
  assert.deepEqual([...new Set(hoverBases)].sort(), ['.usage-item>.usage-hover', '.usage-recalc>.usage-hover', '.usage-tokens .usage-pop'], '停住會出現提示框的三處（內容用量與壓縮次數同一條 .usage-item、重新計算鈕、累積 token）')
  for (const b of new Set(hoverBases)) assert.ok(focusBases.includes(b), `${b}：滑鼠停住有的提示框，鍵盤聚焦也要有`)
  assert.match(base, /\.usage-item:focus-within>\.usage-hover/); assert.match(base, /\.usage-recalc:focus-visible>\.usage-hover/); assert.match(base, /\.usage-tokens:focus-within \.usage-pop/)
  // 提示框都開在元件上方，不蓋住條上的按鈕與數字；提示框自己不收滑鼠事件
  assert.match(base, /\.usage-hover\{display:none;position:absolute;[^}]*bottom:calc\(100% \+ 8px\)[^}]*pointer-events:none/); assert.match(base, /\.usage-pop\{display:none;position:absolute;[^}]*bottom:calc\(100% \+ 10px\)/)
  assert.doesNotMatch(base.split('}').filter(r => /\.usage-/.test(r)).join('}'), /outline:\s*(none|0)\b/, '條上的焦點框不能被拿掉，鍵盤的人要看得出停在哪')
})

test('獨立對話視窗查帳號（usageAccountFromShare）：本機旗標 true 的 Claude 視窗蓋過快照＝帳號不明；旗標 false／缺就用快照；快照沒有這位夥伴走同一條規則不留空', async () => {
  const { usageAccountFromShare } = await import('../../ui/lib/usage/usage-account.mjs')
  const MAILA = { vendor: 'claude', email: MAIL }, UNK = { vendor: 'claude', email: '', unknown: true }
  const share = { 'M1/p1': MAILA, 'M1/c1': { vendor: 'codex', email: 'c@example.test' } }, before = structuredClone(share)
  const fr = (usage, o = {}) => ({ id: 'M1/p1', node: 'M1', engine: 'claude', ...(usage === undefined ? {} : { usage }), ...o })
  assert.deepEqual(usageAccountFromShare(fr({ customConfig: true }), share), UNK, '快照有信箱、本機旗標 true：不能顯示該台使用中帳號（那是別的登入）')
  assert.deepEqual(usageAccountFromShare(fr({ customConfig: false }), share), MAILA); assert.deepEqual(usageAccountFromShare(fr({}), share), MAILA, '旗標缺（遠端視窗）')
  assert.deepEqual(usageAccountFromShare(fr(undefined, { customConfig: true }), share), UNK, '舊的 friend.customConfig 作後備'); assert.deepEqual(usageAccountFromShare(fr({ customConfig: false }, { customConfig: true }), share), MAILA, '用量上的布林優先於後備')
  assert.deepEqual(usageAccountFromShare(fr({ customConfig: 'true' }), share), MAILA, '非布林當缺')
  assert.deepEqual(usageAccountFromShare(fr({}, { id: 'M1/zz' }), share), UNK, '快照沒有這位夥伴：沒有名冊＝帳號不明，不留空')
  assert.deepEqual(usageAccountFromShare(fr({}, { id: 'M1/zz' }), undefined), UNK); assert.deepEqual(usageAccountFromShare(fr({}, { id: 'M1/zz', engine: 'gemini' }), null), { vendor: 'gemini', email: '', unknown: true })
  assert.deepEqual(usageAccountFromShare(fr({ customConfig: true }, { id: 'M1/c1', engine: 'codex' }), share), { vendor: 'codex', email: 'c@example.test' }, '旗標只對 Claude，Codex 照快照')
  assert.equal(usageAccountFromShare(null, share), null); assert.equal(usageAccountFromShare(undefined, share), null)
  assert.deepEqual(share, before, '不改傳入的快照（跟呼叫前的深拷貝比，不是跟同一個物件比）')
})

test('無用量資料的夥伴（Codex、Gemini）的帳號：用同一份名冊同一規則——該台該廠商使用中帳號恰好一個才給信箱，否則帳號不明（不看自訂資料夾旗標）', async () => {
  const { usageAccountOf } = await import('../../ui/lib/usage/usage-account.mjs')
  const acc = (vendor, account, nodes, seen) => ({ vendor, account, plan: '', windows: [], nodes, ...(seen ? { seen_node: seen } : {}) })
  // 真實名冊：Gemini 沒有使用中資訊（nodes 空）但有 seen_node；Codex 也可能有「只被這台讀過、不是使用中」的舊帳號。這兩種都不能被當成使用中帳號
  const roster = { accounts: [acc('codex', 'x@example.test', [{ node: 'M1', current: true }]), acc('codex', 'a@example.test', [{ node: 'M2', current: true }]), acc('codex', 'b@example.test', [{ node: 'M2', current: true }]), acc('codex', 'old@example.test', [], 'M1'), acc('codex', 'seen-only@example.test', [], 'M4'), acc('gemini', 'g@example.test', []), acc('gemini', 'g2@example.test', [], 'M1')] }
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'codex' }, roster), { vendor: 'codex', email: 'x@example.test' })
  assert.deepEqual(usageAccountOf({ node: 'M2', engine: 'codex' }, roster), { vendor: 'codex', email: '', unknown: true }, '同一台兩個使用中＝不猜')
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'gemini' }, roster), { vendor: 'gemini', email: '', unknown: true }, 'Gemini 名冊沒有使用中資訊（就算這台讀過它，seen_node 也不算使用中）')
  assert.deepEqual(usageAccountOf({ node: 'M4', engine: 'codex' }, roster), { vendor: 'codex', email: '', unknown: true }, '只被這台讀過、不是使用中的 Codex 帳號不算（拿掉「使用中」篩選就會顯示信箱）')
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'codex' }, roster), { vendor: 'codex', email: 'x@example.test' }, '同台另有只被讀過的舊帳號：只看使用中那一個，不因多一個而變帳號不明')
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'codex', usage: { customConfig: true } }, roster), { vendor: 'codex', email: 'x@example.test' }, '自訂資料夾旗標只對 Claude')
  const v = usageView(F({ engine: 'codex' }), { account: usageAccountOf({ node: 'M1', engine: 'codex' }, roster) })
  assert.equal(v.mode, 'none'); assert.equal(v.account.email, 'x@example.test')
  const m = mountComponent(UsageBar, { view: v }); try { assert.ok(m.find('.usage-acct .usage-ic-vendor')); assert.equal(m.find('.usage-mail').textContent, 'x@example.test') } finally { m.unmount() }
})

test('預覽標記（「【本機視窗…】」「旗標 false」）只在預覽頁，不在正式畫面程式裡', () => {
  for (const f of ['ui/lib/usage/usage-bar.mjs', 'ui/lib/usage/usage-model.mjs', 'ui/lib/usage/usage-account.mjs', 'ui/lib/chat/chatpane/pane-usage.mjs', 'ui/pages/m/m.html'])
    assert.doesNotMatch(read(f), /【本機視窗|【遠端視窗|【自訂設定資料夾/, f)
})

test('名冊鑑別力：使用中（current）才算——同一台有只被讀過、不是使用中的帳號不能被選上；舊後台 nodes 空＋seen_node 讀過的不猜', async () => {
  const { usageAccountOf } = await import('../../ui/lib/usage/usage-account.mjs')
  const e = (account, nodes, extra = {}) => ({ vendor: 'claude', account, plan: 'max', nodes, windows: [], ...extra })
  const UNKNOWN = { vendor: 'claude', email: '', unknown: true }
  // 舊後台（nodes 是空的）的帳號只靠 seen_node 認「這台讀過」，current 一律 false：不能因為它被讀過就當成使用中
  const mixed = { accounts: [e('x@example.test', [{ node: 'M1', current: true }]), e('old@example.test', [], { seen_node: 'M1' })] }
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude' }, mixed), { vendor: 'claude', email: 'x@example.test' }, '只有使用中的 x 算，讀過的 old 不算（拿掉 current 篩選就會變成兩個＝帳號不明）')
  const onlyOld = { accounts: [e('old@example.test', [], { seen_node: 'M1' })] }
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude' }, onlyOld), UNKNOWN, '舊後台 nodes 空：只讀過、不知道是不是使用中＝帳號不明，不猜')
  const notCur = { accounts: [e('x@example.test', [{ node: 'M1', current: false }, { node: 'M2', current: true }])] }
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude' }, notCur), UNKNOWN, 'current:false 不能被選上')
})

test('失敗後資料太舊的黃點與停住提示照舊保留（只有計算中才排除）', () => {
  const failed = usageView(F({}, U({ ageSec: 3 * 3600, calc: 'failed', calcError: 'x' })), { account: { vendor: 'claude', email: MAIL } })
  assert.ok(failed.stale && failed.recalc.stale, '失敗不能讓資料看起來像新的'); assert.match(failed.recalc.title, /資料是 3 小時前的/)
  const m = mountComponent(UsageBar, { view: failed })
  try { assert.ok(m.find('.usage-recalc.is-stale .usage-dot')); assert.match(m.find('.usage-recalc .usage-hover').textContent, /資料是 3 小時前的/) } finally { m.unmount() }
  const run = usageView(F({}, U({ ageSec: 3 * 3600 })), { local: { running: true, error: '' } })
  assert.equal(run.stale, null, '計算中不顯示黃點')
})

test('獨立對話視窗接線：chat.html 也傳帳號查詢與交接次數上限，名單視窗把它們放進名單快照', () => {
  assert.match(read('ui/pages/chat/chat.html'), /:usage-api="usageApi" :usage-account="usageAccount" :compact-limit="compactLimit"/)
  assert.match(read('ui/pages/chat/chat.js'), /usageAccountFromShare\(fr, snap\.value\?\.usageAccounts\)/); assert.doesNotMatch(read('ui/pages/chat/chat.js'), /snap\.value\?\.usageAccounts\?\.\[/, '不再直接讀快照（會漏掉本機旗標）'); assert.match(read('ui/pages/chat/chat.js'), /snap\.value\?\.compactLimit/)
  assert.match(read('ui/pages/list/core-roster.mjs'), /usageAccounts: usageShare\.value\.accounts, compactLimit: usageShare\.value\.compactLimit/)
  const listJs = read('ui/pages/list/list.js')
  assert.match(listJs, /const next = \{ accounts: Object\.fromEntries\(friends\.value\.map\(f => \[f\.id, usageAccountOf\(f, accounts\.state\.roster\)\]\)/)
  // 無限迴圈守門：sync() 自己會重新指派 friends，監看 friends 的這段只能在算出來的內容真的變了才呼叫 sync（#2714 的 build 因此全部名單頁端到端逾時）
  const w = listJs.slice(listJs.indexOf('watch([friends, () => accounts.state.roster, compactLimit]'))
  const guard = w.indexOf('if (key === usageShareKey) return'), call = w.indexOf('sync()')
  assert.ok(guard > 0 && call > guard, '先比對內容沒變就 return，之後才 sync()')
  assert.match(w.slice(0, call), /usageShareKey = key/, '比對用的鍵要在送出前更新')
})

test('小項：壓縮膠囊貼著數字、帳號格上限 220、百分比與壓縮欄鍵盤可聚焦才看得到提示框、「用量」選單項有底色加粗、手機條字級照設計稿', () => {
  const b = styleCss().replace(/\s+/g, ' '), M = MOBILE.replace(/\s+/g, ' ')
  assert.match(b, /\.usage-compact b\{flex:none;/); assert.match(b, /\.usage-mail\{[^}]*max-width:220px/)
  assert.match(M, /\.usage-menu-item\{[^}]*background:var\(--usage-menu-bg\);font-weight:700/); assert.match(b, /--usage-menu-bg:#d6e8fb/)
  assert.match(M, /\.m-body \.usage-bar\{[^}]*font-size:12px/)
  const d = mountComponent(UsageBar, { view: view() }), p = mountComponent(UsageBar, { view: view(), phone: true })
  try {
    for (const sel of ['.usage-ctx', '.usage-compact', '.usage-tokens', '.usage-recalc']) assert.ok(d.find(sel).getAttribute('tabindex') !== null || sel === '.usage-recalc', sel)
    assert.equal(p.find('.usage-ctx').getAttribute('tabindex'), null)
    assert.doesNotMatch(read('ui/lib/usage/usage-bar.mjs'), /'is-none' : '',/)
  } finally { d.unmount(); p.unmount() }
})
