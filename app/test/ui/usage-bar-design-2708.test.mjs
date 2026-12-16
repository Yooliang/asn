// #2708 用量列（續）：欄寬固定、停住提示、設計稿色碼與尺寸、結果提示、手機設定與選單。與 usage-bar-2708.test.mjs 同一組假資料，另開一檔是因為單檔測試上限 500 行。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { UsageBar, UsageSheet } from '../../ui/lib/usage/usage-bar.mjs'
import { usageView } from '../../ui/lib/usage/usage-model.mjs'
import { AsnLookPanel } from '../../ui/parts/look-panel.mjs'
import { tellProbe } from '../helpers/pane-result.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { styleCss } from '../helpers/ui-css.mjs'
const kitCss = () => fs.readFileSync(new URL('../../ui/themes/base/kit.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n').replace(/\s+/g, ' ')

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const MODERN = read('ui/themes/modern/modern.css'), LINE = read('ui/themes/line/line.css'), MOBILE = read('ui/themes/base/mobile.css')
const MAIL = 'x@example.test'
const U = (o = {}) => ({ has: true, account: null, ctxPct: null, compact: 2, compactLimit: 4, tokens: { total: 1_680_000, here: 410_000, before: 1_270_000, sub: 90_000, cacheRead: 37_770_000 }, ageSec: 60, device: '工作機', calc: 'idle', calcError: '', ...o })
const F = (o = {}, u = U()) => ({ id: 'M1/p1', node: 'M1', agent: 'a', nick: 'a', engine: 'claude', status: 'idle', contextPct: 62, partnerId: 'p_' + 'a'.repeat(20), usage: u, ...o })
const view = (f = F(), o = {}) => usageView(f, { account: { vendor: 'claude', email: MAIL }, ...o })

// ---- 欄寬固定（#2708 擁有者：「他們的寬看看能不能固定一下」）：每欄固定寬度、列與列對齊、狀態改變不跳動 ----
const T0 = new Date(2026, 11, 5, 14, 10).getTime()   // 用本機時區的年月日時分組出來，測試在任何時區都一樣
const cols = m => ['.usage-ctx', '.usage-compact', '.usage-tokens'].map(sel => !!m.find(sel))   // 條上一律三欄、沒有鈕（#2731：鈕都在明細裡）
const STATES = {
  閒著: view(), 資料太舊: view(F({}, U({ ageSec: 7200 }))), 計算中: view(F(), { local: { running: true, error: '' } }),
  快滿: view(F({ contextPct: 91 }, U({ compact: 3 }))), 失敗: view(F({}, U({ calc: 'failed', calcError: 'x' }))), 非本機: view(F(), { isLocal: false }),
  次數未知: view(F({}, U({ compact: null, compactLimit: null }))), 百分比未知: view(F({ contextPct: null }, U({ ctxPct: null }))),
  按過起算: view(F({}, U({ firstAt: T0, sinceAt: T0, sinceTotal: 120_000 })), { now: T0 }), 起算確認中: view(F(), { since: { phase: 'confirming' } }), 起算中: view(F(), { since: { phase: 'busy' } }),
  起算連不上: view(F(), { since: { offline: true } }), 起算失敗: view(F(), { since: { failText: '重新起算沒有成功，請稍後再試' } }),
}

test('欄寬固定：各狀態（閒著、太舊、計算中、快滿、失敗、非本機、次數未知、百分比未知）各欄一個都不少（電腦與手機都是三欄、條上沒有鈕），右側欄不被失敗文字擠掉', () => {
  for (const phone of [false, true]) for (const [name, v] of Object.entries(STATES)) {
    const m = mountComponent(UsageBar, { view: v, phone })
    try { assert.deepEqual(cols(m), [true, true, true], `${phone ? '手機' : '電腦'}「${name}」每一欄都要在原位`); assert.equal(m.findAll('.usage-bar button').filter(b => !b.closest('.usage-pop')).length, 0, `${name}：條上沒有任何鈕`) } finally { m.unmount() }
  }
})

test('欄寬固定：沒資料的欄放「—」或淡色空槽佔位；計算中不顯示數字但欄位仍在', () => {
  const unk = mountComponent(UsageBar, { view: STATES.百分比未知 }), run = mountComponent(UsageBar, { view: STATES.計算中 }), bad = mountComponent(UsageBar, { view: STATES.失敗 }), ck = mountComponent(UsageBar, { view: STATES.次數未知 })
  try {
    assert.equal(unk.find('.usage-ctx .usage-ph').textContent, '—'); assert.ok(unk.find('.usage-ctx .usage-meter.is-pending'), '條位置是淡色空條')
    assert.equal(ck.find('.usage-compact b').textContent, '—')
    assert.ok(run.find('.usage-tokens .usage-meter.is-pending'), '計算中 token 位置是淡色空槽'); assertNoEl(run, '.usage-tokens b')
  } finally { unk.unmount(); run.unmount(); bad.unmount(); ck.unmount() }
})

test('欄寬固定：失敗時右側各欄原位不動、數字保留，條上沒有紅字（電腦、手機同）', () => {
  for (const phone of [false, true]) {
    const bad = mountComponent(UsageBar, { view: STATES.失敗, phone }), ok = mountComponent(UsageBar, { view: STATES.閒著, phone })
    try {
      const names = m => [...m.find('.usage-bar').children].map(e => e.className.split(' ').slice(0, 2).join(' '))
      assert.deepEqual(names(bad), names(ok), '失敗與閒著的欄一模一樣'); assertNoEl(bad, '.usage-bad')
      assert.equal(bad.find('.usage-tokens b').textContent, ok.find('.usage-tokens b').textContent)
    } finally { bad.unmount(); ok.unmount() }
  }
})

test('欄寬固定：樣式原文——各欄都有固定寬度宣告、帳號欄彈性＋省略號、失敗原因佔帳號格、手機各欄固定寬（拿掉就紅）', () => {
  const base = styleCss().replace(/\s+/g, ' '), css = MOBILE.replace(/\s+/g, ' ')
  assert.match(base, /\.usage-bar\{--usage-ic:15px;--usage-in:5px;--usage-w-meter:96px;--usage-w-pct:4ch;--usage-w-compact:34px;--usage-w-tokens:10ch;/)
  assert.match(base, /\.usage-ctx\{width:calc\(/); assert.match(base, /\.usage-ctx b\{flex:none;width:var\(--usage-w-pct\);text-align:right\}/)
  assert.match(base, /\.usage-compact\{width:calc\(/); assert.match(base, /\.usage-tokens\{width:calc\(/)
  assert.doesNotMatch(base, /\.usage-recalc|\.usage-since-mark/, '條尾的鈕與起算小字的樣式整個拿掉（#2731 改版）'); assert.match(base, /\.usage-pop-since-btn,\.usage-sheet-since-btn\{[^}]*width:100%[^}]*min-height:28px/, '明細裡的「重新起算」整寬')
  assert.match(base, /\.usage-acct\{[^}]*flex:0 1 auto;min-width:0/, '帳號欄可縮不可撐：撐開就把壓縮推離帳號'); assert.match(base, /\.usage-mail\{overflow:hidden;text-overflow:ellipsis/)
  assert.doesNotMatch(base, /usage-bad-desk/)
  assert.match(base, /\.usage-compact b\{[^}]*padding:0;border:0/, '一般狀態數字貼圖示（設計稿 5px），沒有內縮'); assert.match(base, /\.usage-compact\.is-hot b\{padding:0 7px;border:1px solid transparent;line-height:16px;/, '到了自動交接那一輪的膠囊：內縮 8（框 1＋內距 7）＝設計稿 padding:0 8px；膠囊高＝行高 16＋框 2＝18（設計稿 line-height:18、無框）；欄位寬度由 .usage-compact 固定，亮不亮右邊的欄位都不動')
  assert.match(base, /\.usage-tokens>\.usage-meter\.is-pending\{width:34px;height:9px/, '計算中累積欄只放一小段灰膠囊，不是會伸展的灰條')
  assert.match(css, /\.m-body \.usage-bar\{[^}]*--usage-w-compact:34px;--usage-w-tokens:10ch/); assert.match(css, /\.m-body \.usage-ctx\{flex:1 1 0;width:auto;min-width:112px\}/)
  assert.doesNotMatch(css, /\.usage-tokens\{flex:0 1 auto/, '手機累積欄不隨內容伸縮')
})

test('額度列的排法（#3037 擁有者）：順序壓縮、累積、進度條；電腦只有帳號在左、後三欄一起靠右且前兩欄跟著內容寬；手機照固定欄寬、進度條吃剩下的（拿掉就紅；真排版由冒煙的底部列檢查量）', () => {
  for (const phone of [false, true]) {
    const m = mountComponent(UsageBar, { view: STATES.閒著, phone })
    try {
      const order = [...m.find('.usage-bar').children].map(e => e.className.split(' ').slice(0, 2).join(' '))
      assert.deepEqual(order, [...(phone ? [] : ['usage-acct']), 'usage-item usage-compact', 'usage-item usage-tokens', 'usage-item usage-ctx'])
      assert.ok(m.find('.usage-bar').classList.contains(phone ? 'is-phone' : 'is-desk'), '電腦的排法掛在 is-desk 上')
    } finally { m.unmount() }
  }
  const base = styleCss().replace(/\s+/g, ' '), css = MOBILE.replace(/\s+/g, ' ')
  assert.match(base, /\.usage-bar\.is-desk \.usage-compact\{width:auto;margin-left:auto\}/, '電腦：從壓縮那格起整組靠右')
  assert.match(base, /\.usage-bar\.is-desk \.usage-tokens\{width:auto\}/, '電腦：累積欄跟著內容寬，和進度條之間不留一塊空')
  assert.match(base, /\.usage-bar\.is-desk \.usage-ctx\{width:auto\}/, '電腦：進度條那格照內容寬；固定寬用一般字重算，粗體的百分比會凸出右緣')
  assert.match(base, /\.usage-ctx>b\{display:flex;justify-content:flex-end\}/, '「100%」比欄寬寬，要往左吃，不凸出右緣')
  assert.match(base, /\.usage-none\{[^}]*margin-left:auto/)
  assert.match(base, /\.usage-pop\{[^}]*left:50%;transform:translateX\(-50%\)/, '累積那格寬度跟著內容，明細置中在它上方')
  assert.match(css, /\.m-body \.usage-none\{flex:1;justify-content:flex-end\}/)
})

// ---- 設計稿畫法（#2708 擁有者質疑「畫面沒照設計稿」）----
test('停住提示（電腦）：黑底圓角提示框，元件用 aria-describedby 指向它、不用原生 title；手機沒有提示框、保留 title', () => {
  const d = mountComponent(UsageBar, { view: STATES.快滿 }), p = mountComponent(UsageBar, { view: STATES.快滿, phone: true })
  try {
    const c = d.find('.usage-compact'), tip = d.find('.usage-compact .asn-hover-tip')
    assert.equal(tip.getAttribute('role'), 'tooltip'); assert.equal(c.getAttribute('aria-describedby'), tip.getAttribute('id')); assert.equal(c.getAttribute('title'), null)
    const rc = d.find('.usage-pop-since-btn'); assert.equal(rc.getAttribute('title'), null); assertNoEl(rc, '.asn-hover-tip', '明細裡的鈕不再掛停住提示框；說明是鈕旁邊的一行字')
    assertNoEl(p, '.asn-hover-tip'); assert.equal(p.find('.usage-compact').getAttribute('title'), '已壓縮 3 次，請交接')
    const base = styleCss().replace(/\s+/g, ' ')
    const kit = kitCss(); assert.ok(c.classList.contains('asn-hover-host')); assert.doesNotMatch(base, /usage-hover/)
    assert.match(kit, /\.asn-hover-tip\{display:none;position:absolute;[^}]*border-radius:6px;background:var\(--hover-tip-bg\)/); assert.match(kit, /--hover-tip-bg:#2b2f36/)
    assert.match(kit, /\.asn-hover-tip::after\{[^}]*border-top-color:var\(--hover-tip-bg\)/, '箭頭朝下指向元件')
    assert.match(kit, /\.asn-hover-host:hover>\.asn-hover-tip,[^{]*focus-within>\.asn-hover-tip[^{]*\{display:block\}/, '滑鼠停住或聚焦才出現')
  } finally { d.unmount(); p.unmount() }
})

test('沒有用量資料那一列：電腦左邊一定有帳號那一格（查不到寫「帳號不明」，Codex 用終端機圖示）、右邊「無用量資料」', () => {
  const codex = usageView(F({ engine: 'codex', contextPct: null }, null))   // #2760：沒供資料才 none   // 沒給帳號
  assert.deepEqual(codex.account, { vendor: 'codex', email: '帳號不明', unknown: true })
  const d = mountComponent(UsageBar, { view: codex })
  try {
    assert.ok(d.find('.usage-acct .usage-ic-vendor')); assert.equal(d.find('.usage-mail').textContent, '帳號不明'); assert.ok(d.find('.usage-none'))
    const kids = [...d.find('.usage-bar').children].map(e => e.className.split(' ')[0]); assert.ok(kids.indexOf('usage-acct') < kids.indexOf('usage-none'))
  } finally { d.unmount() }
  assert.equal(usageView(F({ engine: 'codex', contextPct: null }, null), { account: { vendor: 'codex', email: MAIL } }).account.email, MAIL, '查得到就放信箱')
})

// ---- 設計稿色碼與尺寸（asn佩驗收差異表 #3、8、10～21、24、27、33）----
test('設計稿色碼：三外觀的長條、琥珀膠囊、旗子鈕、小黃點、Claude 圖示、條底色都用設計稿值（拿掉就紅）', () => {
  const base = styleCss(), css = f => f.replace(/\s+/g, ' ')
  assert.match(base, /--usage-claude:#b8532f/); assert.match(base, /--usage-dot:#d98c00/)
  assert.match(base, /--usage-ok:#2f9a1a;--usage-ok-trk:#d3e8cc;--usage-warn:#d98c00;--usage-warn-trk:#f8e2b8;--usage-bad:#c9302b;--usage-bad-trk:#f2cdcb/)
  assert.match(base, /--usage-hot-bg:#fbe8c6/); assert.match(base, /--usage-hot-fg:#7a4d00/); assert.match(base, /--usage-bar-bg:linear-gradient\(#f6faff,#e2edf9\)/)
  assert.match(base, /--usage-btn-bg:linear-gradient\(#fdfeff 0 45%,#dfeaf6 50%,#eaf2fb\);--usage-btn-bd:#7a9ec4/)
  assert.match(base, /--usage-btnw-bd:#c98a12/)
  assert.match(css(MODERN), /--usage-ok:#2f8a5c;--usage-ok-trk:#d9ece2;--usage-btnw-bg:#fbf0d8;--usage-btnw-bd:#d9a63a;[^}]*--usage-warn:#d79a1e;--usage-warn-trk:#f4e6c8;--usage-bad:#c4463d;--usage-bad-trk:#f1d6d3;--usage-hot-bg:#f6e9cf/)
  assert.match(css(LINE), /--usage-ok:#17803f;--usage-ok-trk:#d4ecdc;--usage-btnw-bg:#fbf0d8;--usage-btnw-bd:#d9a63a/)
  assert.match(css(MODERN), /--usage-rb:999px/); assert.match(css(LINE), /--usage-rb:999px/); assert.match(base, /--usage-rb:3px/)
  const b = base.replace(/\s+/g, ' ')
  assert.match(b, /\.usage-strip\{padding:0 var\(--sp-3\)/); assert.match(kitCss(), /--sp-3:12px/, '左右內距是 --sp-3，值 12px'); assert.doesNotMatch(b, /\.usage-strip\{[^}]*(?:min-)?height:/); assert.match(b, /\.usage-bar\{[^}]*gap:14px[^}]*height:100%/)
  assert.match(b, /\.usage-ic\{[^}]*width:var\(--usage-ic\)/); assert.match(b, /\.usage-bar\{--usage-ic:15px/)
  assert.match(b, /\.usage-acct \.usage-ic-claude\{color:var\(--usage-claude\)\}/)
  assert.match(b, /\.usage-meter\.tone-mid\{background:var\(--usage-warn-trk\)\}/, '軌道跟著色階變淡')
  assert.match(b, /\.usage-compact\.is-hot \.usage-ic\{color:var\(--usage-hot-fg\)\}/, '到了自動交接那一輪，圖示一起變色')
  assert.match(b, /\.usage-dot\{[^}]*width:9px;height:9px[^}]*border:1\.5px solid var\(--panel\)/)
  assert.match(b, /\.usage-pop-since-btn\[aria-disabled="true"\],\.usage-sheet-since-btn\[aria-disabled="true"\]\{background:var\(--usage-btno-bg\)/, '變灰是灰底，不是變淡')
  assert.match(b, /\.usage-pop\{[^}]*width:230px[^}]*border-radius:var\(--usage-pop-r\)/); assert.match(b, /\.usage-pop::after\{/); assert.match(b, /\.usage-pop \.usage-row\{line-height:24px\}/)
  assert.doesNotMatch(b, /usage-bubble/, '另開的就地說明泡泡拿掉了，灰鈕說明改走共用的結果提示')
})

test('燒橘 Claude 圖示、抽屜頂端把手、抽屜字級列高照設計稿；不畫子代理；還沒到自動交接那一輪，抽屜沒有「請交接」', () => {
  const hot = view(F({ contextPct: 91 }, U({ compact: 3 }))), s = mountComponent(UsageSheet, { view: hot }), plain = mountComponent(UsageSheet, { view: view() })
  try {
    assert.ok(s.find('.usage-sheet-grip')); assert.doesNotMatch(s.find('.usage-sheet').textContent, /子代理/); assertNoEl(plain, '.usage-sheet-hot'); assert.doesNotMatch(plain.find('.usage-sheet').textContent, /請交接/)
    assert.deepEqual(s.findAll('.usage-sheet .usage-row span').map(e => e.textContent), ['這位夥伴合計', '本視窗', '之前的視窗'])
    const M = MOBILE.replace(/\s+/g, ' ')
    assert.match(M, /\.usage-sheet-grip\{[^}]*width:36px;height:4px/); assert.match(M, /\.usage-sheet-acct \.usage-ic-claude\{color:var\(--usage-claude\)\}/)
    assert.match(styleCss().replace(/\s+/g, ' '), /\.usage-pop-since-btn,\.usage-sheet-since-btn\{[^}]*background:var\(--usage-btn-bg\)/, '抽屜的鈕與電腦明細裡的鈕同一組樣式（底色在共用檔，手機檔只放大高與字）')
    assert.match(M, /\.usage-menu-item\{min-height:44px;/)
    assert.match(M, /\.usage-sheet \.usage-row\{[^}]*min-height:24px[^}]*font-size:12\.5px/); assert.match(M, /\.usage-sheet-since-btn\{[^}]*min-height:44px[^}]*font-size:13\.5px/, '只有重新起算鈕保留 44 觸控目標')
  } finally { s.unmount(); plain.unmount() }
})

test('手機頁：「⋯」選單的「用量」排第一項、用錢幣圖示；設定→外觀的開關列是卡片內一列（圖示＋標題說明＋開關），說明用設計稿短句', () => {
  const html = read('ui/pages/list/list.html')
  const frame = read('ui/parts/phone-frame.mjs')
  const menu = frame.slice(frame.indexOf('<template v-if="menu">')), iUsage = menu.indexOf('v-if="view.usage"'), iPin = menu.indexOf('v-if="pin"')
  assert.ok(iUsage > 0 && iUsage < iPin, '用量在最上面'); assert.match(menu.slice(iUsage, iUsage + 300), /name="coin"/)
  const narrowChat = read('ui/pages/list/use-narrow-chat.mjs')
  assert.match(narrowChat, /const usageRow = computed\(\(\) => \(!usageBar\.value && usageAvailable\.value \? \{ label: USAGE_TEXT\.sheetTitle \} : null\)\)/)
  assert.match(narrowChat, /usage: usageRow\.value/)
  const m = mountComponent(AsnLookPanel, { items: [{ key: 'skin' }], skin: 'aero', layout: 'stack', usageBar: true })
  try {
    assert.ok(m.find('.asn-look-usage .asn-look-usage-row .asn-look-usage-ic svg')); assert.match(m.find('.asn-look-usage-txt').textContent, /對話底部顯示用量列關掉後從「⋯」→「用量」查看/)
    assert.ok(m.find('.asn-look-usage-row[role="switch"]')); assert.equal(m.findAll('.asn-look-usage-row input[type=checkbox]').length, 0)
    const shared = read('ui/parts/style-settings.css')
    assert.match(html, /href="\.\.\/\.\.\/parts\/style-settings\.css"/, '手機頁要載到這份樣式')
    assert.match(shared.replace(/\s+/g, ' '), /\.asn-look-usage-row\{[^}]*min-height:60px/); assert.match(shared, /\.asn-look-usage-ic\{[^}]*width:30px;height:30px/)
  } finally { m.unmount() }
})

test('累積 token 數字貼著圖示，欄寬固定不變；手機設定外觀三選一：單一卡片、三列各 48、名稱靠左、圓鈕靠右、分隔線', () => {
  const b = styleCss().replace(/\s+/g, ' '), M = MOBILE.replace(/\s+/g, ' ')
  assert.match(b, /\.usage-tokens>b,\.usage-tokens>\.usage-ph\{[^}]*text-align:left\}/); assert.match(b, /\.usage-tokens\{width:calc\(/)
  assert.match(M, /\.m-form\.skin-pick\.is-stack\{gap:0;padding:0;overflow:hidden;align-items:stretch\}/)
  assert.match(M, /\.m-form\.skin-pick\.is-stack \.skin-opt\{[^}]*justify-content:space-between[^}]*min-height:48px[^}]*border-bottom:1px solid var\(--line\)/)
  assert.match(M, /\.m-form\.skin-pick\.is-stack \.skin-opt input\{order:2\}/); assert.match(M, /\.m-form\.skin-pick\.is-stack \.skin-mini\{display:none\}/)
  assert.doesNotMatch(M, /(^|[ }])\.m-form \.skin-opt:last-child/, '只動手機外觀頁，不碰別處共用規則')
})

test('灰鈕有說明：明細裡的「重新起算」（連不上、起算中）變灰；連不上時鈕上方留一行說明、點下去用結果提示說同一句；明細裡灰掉的「校準數字」也一樣（不在這台）', async () => {
  const off = mountComponent(UsageBar, { view: STATES.起算連不上 }), run = mountComponent(UsageBar, { view: STATES.起算中 })
  try {
    assert.equal(off.find('.usage-pop-since .usage-pop-small').textContent, '現在連不上，連線後才能重新起算'); assert.ok(off.find('.usage-pop-since-btn').previousElementSibling === off.find('.usage-pop-small'), '說明緊貼在鈕上方')
    assertNoEl(run, '.usage-pop-small', '起算中不另寫說明字'); assert.ok(run.find('.usage-pop-since-btn.is-busy'))
  } finally { off.unmount(); run.unmount() }
  for (const [name, text] of [['起算連不上', '現在連不上，連線後才能重新起算'], ['起算中', '起算中…']]) {
    const probe = tellProbe()
    const d = mountComponent(UsageBar, { view: STATES[name] }, { provide: probe.provide })
    try {
      const b = d.find('.usage-pop-since-btn')
      assert.equal(b.getAttribute('aria-disabled'), 'true', '用 aria-disabled，不是 disabled：停用的按鈕收不到點擊就沒有說明'); assert.equal(b.getAttribute('disabled'), null)
      await d.trigger(b, 'click')
      assert.deepEqual(probe.calls, [['usage_hint_ok', text]], `${name}：按一下灰鈕就看得到說明（對話底部條）`)
      assert.equal((d.emitted('since') ?? []).length, 0, `${name}：灰的鈕不發事件`); assertNoEl(d, '.usage-bubble', '不另開泡泡')
    } finally { d.unmount() }
  }
  const remote = mountComponent(UsageBar, { view: STATES.非本機 })
  try {
    assert.match(remote.find('.usage-pop-calib .usage-calib-aside').textContent, /要在這位夥伴所在的電腦上才能校準/)
    assert.equal(remote.find('.usage-pop-since-btn').getAttribute('aria-disabled'), 'false', '重新起算在別台電腦照樣能按')
  } finally { remote.unmount() }
  const probe = tellProbe(), ok = mountComponent(UsageBar, { view: STATES.閒著 }, { provide: probe.provide })
  try { await ok.trigger(ok.find('.usage-pop-since-btn'), 'click'); assert.deepEqual(probe.calls, [], '能按的鈕不出說明（照常發 since）'); assert.equal(ok.emitted('since').length, 1) } finally { ok.unmount() }
})

test('手機抽屜：連不上與失敗說明在重新起算鈕上方、確認說明在鈕下方；沒有校準數字；鈕高 44', () => {
  const textOf = v => { const m = mountComponent(UsageSheet, { view: v }); try { return m.find('.usage-sheet').textContent } finally { m.unmount() } }
  assert.match(textOf(STATES.起算連不上), /現在連不上，連線後才能重新起算/)
  assert.match(textOf(STATES.起算失敗), /重新起算沒有成功，請稍後再試/)
  assert.match(textOf(STATES.起算確認中), /再按一次確認/)
  for (const v of [STATES.閒著, STATES.計算中, STATES.資料太舊]) assert.doesNotMatch(textOf(v), /連線後才能重新起算|重新起算沒有成功|再按一次確認|校準數字/)
  assert.match(MOBILE.replace(/\s+/g, ' '), /\.usage-sheet-since-btn\{[^}]*min-height:44px/)
})

test('手機抽屜列距：分區、內文縮 14、長條 10、問號鈕與氣泡', () => {
  const M = MOBILE.replace(/\s+/g, ' ')
  assert.match(M, /\.usage-sec\{[^}]*border-top:1px solid var\(--line\)/)
  assert.doesNotMatch(M, /\.usage-sec:first-child\{[^}]*border-top:0/, '第一區上方也要有分隔線，就在帳號列下面（設計稿 v5 第 2 節）')
  assert.match(M, /\.usage-sheet-since\{[^}]*border-top:1px solid var\(--line\)/, '重新起算上面一條分隔線（設計稿 v5 第 2 節）')
  assert.match(M, /\.usage-sec>:not\(\.usage-sheet-h\):not\(\.usage-sheet-since\)\{margin-left:14px\}/)
  assert.match(M, /\.usage-gauge\{height:10px/)
  assert.match(M, /\.usage-sheet-h \.asn-note\{justify-content:flex-start;margin-left:14px/)
  assert.match(read('ui/pages/list/list.html'), /class="m-ops-panel usage-panel"/)
})

test('手機抽屜：到了自動交接那一輪壓縮區換琥珀小標，字與電腦停住提示同一句', () => {
  const m = mountComponent(UsageSheet, { view: STATES.快滿 })
  try {
    assert.equal(m.find('.usage-sheet-hot').textContent, '已壓縮 3 次，請交接')
    assert.equal(m.findAll('.usage-sheet-hot').length, 1)
  } finally { m.unmount() }
  const desk = mountComponent(UsageBar, { view: STATES.快滿 })
  try { assert.equal(desk.find('.usage-compact .asn-hover-tip').textContent, '已壓縮 3 次，請交接') } finally { desk.unmount() }
  assert.doesNotMatch(read('ui/lib/usage/usage-bar.mjs').replace(/\/\/[^\n]*/g, ''), /請交接/, '字串只放在 usage-model.mjs 一處')
})

test('鍵盤聚焦（Tab）：內容用量、壓縮次數、累積 token 都能 Tab 到（累積那格聚焦＝明細浮層釘住、裡面的鈕才按得到），提示框跟滑鼠停住同一份樣式、開在上方不蓋住數字、焦點框沒被拿掉（拿掉就紅）', () => {
  const d = mountComponent(UsageBar, { view: view() })
  try {
    for (const sel of ['.usage-ctx', '.usage-compact', '.usage-tokens']) assert.equal(d.find(sel).getAttribute('tabindex'), '0', `${sel} 要能用 Tab 停上去`)
    const rc = d.find('.usage-pop-since-btn'); assert.equal(rc.tagName, 'BUTTON', '原生按鈕本來就能 Tab'); assert.equal(rc.getAttribute('disabled'), null, '變灰用 aria-disabled，不用 disabled（停用的按鈕 Tab 不到、也收不到點擊）')
    for (const sel of ['.usage-ctx', '.usage-compact']) assert.ok(d.find(`${sel}.asn-hover-host>.asn-hover-tip`), `${sel} 的提示框存在`)
    assert.ok(d.find('.usage-tokens .usage-pop')); assert.equal(d.find('.usage-pop').getAttribute('role'), 'dialog', '明細是可操作的小視窗，不是提示框')
  } finally { d.unmount() }
  const base = styleCss().replace(/\s+/g, ' ')
  // 每一條「停住就顯示」的選擇器，都要有同一個目標的聚焦版本（同一條規則裡），而且四個提示框的目標一個不少
  const shows = [...base.matchAll(/([^{}]+)\{display:(?:block|flex)\}/g)].map(x => x[1].trim()).filter(sel => /\.usage-(hover|pop)\b/.test(sel))
  const norm = sel => sel.replace(/:(hover|focus-within|focus-visible|focus)\b/g, '')
  const hoverBases = [], focusBases = []
  for (const group of shows) for (const sel of group.split(',').map(x => x.trim())) { (/:hover\b/.test(sel) ? hoverBases : /:focus/.test(sel) ? focusBases : []).push(norm(sel)) }
  assert.deepEqual([...new Set(hoverBases)].sort(), ['.usage-tokens .usage-pop'], '用量列自己只剩累積 token 的明細；內容用量與壓縮次數的提示框走共用的 AsnHoverTip（kit.css），條尾沒有鈕，就沒有鈕的提示框')
  for (const b of new Set(hoverBases)) assert.ok(focusBases.includes(b), `${b}：滑鼠停住有的提示框，鍵盤聚焦也要有`)
  assert.match(kitCss(), /\.asn-hover-host:focus-within>\.asn-hover-tip/); assert.match(base, /\.usage-tokens:focus-within \.usage-pop/, '累積那格有焦點（按一下條或 Tab 到）＝明細釘住，裡面的鈕才按得到'); assert.match(base, /\.usage-pop::before\{[^}]*height:12px/, '浮層與條中間的縫有一座橋，滑鼠從條走向鈕不會斷')
  const dis = base.indexOf('.usage-tokens.is-dismissed .usage-pop{display:none}'), shown = base.indexOf('.usage-tokens:hover .usage-pop')
  assert.ok(dis > shown && shown >= 0, '按 Esc 收起：is-dismissed 的規則在 :hover 顯示規則之後、同樣權重，滑鼠還停著也收')
  assert.match(base, /\.usage-pop-calib\{[^}]*flex-direction:row-reverse/, '校準數字那一列：說明在左、鈕在右（與手機抽屜一致）'); assert.doesNotMatch(base, /is-busy[^{}]*\.usage-ic\{animation/, '起算中旗子不轉（字改「起算中…」）')
  // 提示框都開在元件上方，不蓋住條上的按鈕與數字；提示框自己不收滑鼠事件
  assert.match(kitCss(), /\.asn-hover-tip\{display:none;position:absolute;[^}]*bottom:calc\(100% \+ 8px\)[^}]*pointer-events:none/); assert.match(base, /\.usage-pop\{display:none;position:absolute;[^}]*bottom:calc\(100% \+ 10px\)/)
  assert.doesNotMatch(base.split('}').filter(r => /\.usage-/.test(r)).join('}'), /outline:\s*(none|0)\b/, '條上的焦點框不能被拿掉，鍵盤的人要看得出停在哪')
})

test('獨立對話視窗查帳號（usageAccountFromShare）：本機旗標 true 的 Claude 視窗蓋過快照＝帳號不明；旗標 false／缺就用快照，夥伴物件上的舊旗標不算；快照沒有這位夥伴走同一條規則不留空', async () => {
  const { usageAccountFromShare } = await import('../../ui/lib/usage/usage-account.mjs')
  const MAILA = { vendor: 'claude', email: MAIL }, UNK = { vendor: 'claude', email: '', unknown: true }
  const share = { 'M1/p1': MAILA, 'M1/c1': { vendor: 'codex', email: 'c@example.test' } }, before = structuredClone(share)
  const fr = (usage, o = {}) => ({ id: 'M1/p1', node: 'M1', engine: 'claude', ...(usage === undefined ? {} : { usage }), ...o })
  assert.deepEqual(usageAccountFromShare(fr({ customConfig: true }), share), UNK, '快照有信箱、本機旗標 true：不能顯示該台使用中帳號（那是別的登入）')
  assert.deepEqual(usageAccountFromShare(fr({ customConfig: false }), share), MAILA); assert.deepEqual(usageAccountFromShare(fr({}), share), MAILA, '旗標缺（舊版電腦端的遠端視窗）')
  assert.deepEqual(usageAccountFromShare(fr(undefined, { customConfig: true }), share), MAILA, '夥伴物件上的舊 customConfig 不再當後備（#2716）'); assert.deepEqual(usageAccountFromShare(fr({ customConfig: false }, { customConfig: true }), share), MAILA, '只看用量上的布林')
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
  const v = usageView(F({ engine: 'codex', contextPct: null }, null), { account: usageAccountOf({ node: 'M1', engine: 'codex' }, roster) })
  assert.equal(v.mode, 'none'); assert.equal(v.account.email, 'x@example.test')
  const m = mountComponent(UsageBar, { view: v }); try { assert.ok(m.find('.usage-acct .usage-ic-vendor')); assert.equal(m.find('.usage-mail').textContent, 'x@example.test') } finally { m.unmount() }
})

test('預覽標記（「【本機視窗…】」「旗標 false」）只在預覽頁，不在正式畫面程式裡', () => {
  for (const f of ['ui/lib/usage/usage-bar.mjs', 'ui/lib/usage/usage-model.mjs', 'ui/lib/usage/usage-account.mjs', 'ui/lib/chat/chatpane/pane-usage.mjs', 'ui/pages/list/list.html'])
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

test('失敗後資料太舊的黃點與說明照舊保留（只有計算中才排除）', () => {
  const failed = usageView(F({}, U({ ageSec: 3 * 3600, calc: 'failed', calcError: 'x' })), { account: { vendor: 'claude', email: MAIL } })
  assert.ok(failed.stale && failed.recalc.stale, '失敗不能讓資料看起來像新的'); assert.match(failed.stale.title, /資料是 3 小時前的/)
  const m = mountComponent(UsageBar, { view: failed })
  try { assert.ok(m.find('.usage-tokens .usage-tok-ic .usage-dot')); assert.match(m.find('.usage-pop-calib .usage-calib-aside').textContent, /資料是 3 小時前的/) } finally { m.unmount() }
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
    for (const sel of ['.usage-ctx', '.usage-compact', '.usage-tokens']) assert.ok(d.find(sel).getAttribute('tabindex') !== null, sel)
    assert.equal(p.find('.usage-ctx').getAttribute('tabindex'), null)
    assert.doesNotMatch(read('ui/lib/usage/usage-bar.mjs'), /'is-none' : '',/)
  } finally { d.unmount(); p.unmount() }
})

test('電腦版窄版用量列不溢出（#3959）：帳號先縮、進度條可縮；並排右欄 520 寬時窄版規則省下的寬度蓋過審查量到的 47px 溢出（拿掉就紅）', () => {
  const b = styleCss().replace(/\s+/g, ' ')
  assert.match(b, /\.usage-bar\.is-desk \.usage-acct\{flex-shrink:10\}/, '窄版先縮帳號信箱，不先吃進度條')
  assert.match(b, /\.usage-bar\.is-desk \.usage-ctx\{flex:0 1 auto;min-width:0\}/, '進度條那格可縮，百分比才不會被推出右緣')
  assert.doesNotMatch(LINE + MODERN, /\.usage-ctx|\.usage-meter|\.usage-acct/, '另外兩套外觀只換色票變數，窄版規則在共用樣式就三套都吃到')
  const px = re => { const v = b.match(re)?.[1], t = v?.match(/^var\(--(sp-\d)\)$/); return t ? Number(kitCss().match(new RegExp(`--${t[1]}:(\\d+)px`))?.[1]) : Number(v?.replace(/px$/, '')) }
  const gap = px(/@media \(max-width:640px\)\{.*?\.usage-bar\.is-desk\{gap:(\d+px|var\(--sp-\d\))\}/)
  const meterMin = px(/@media \(max-width:640px\)\{.*\.usage-ctx \.usage-meter\{min-width:(\d+px)\}/)
  const pad = px(/@media \(max-width:640px\)\{\.usage-strip\{padding:0 (\d+px|var\(--sp-\d\))\}/)
  const saved = (px(/\.usage-bar\{[^}]*gap:(\d+px|var\(--sp-\d\))/) - gap) * 3 + (px(/\.usage-bar\.is-desk \.usage-ctx \.usage-meter\{flex:0 1 auto;min-width:(\d+px)\}/) - meterMin) + (px(/\.usage-strip\{padding:0 (\d+px|var\(--sp-\d\))/) - pad) * 2
  assert.ok(saved >= 47, `窄版規則共省 ${saved}px，要蓋過並排 520 寬量到的 47px 溢出，百分比右緣才進得了右欄`)
})
