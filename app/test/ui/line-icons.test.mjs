// 線條圖示（0.2.21，#1461）：一份共用來源（ui/lib/chat/line-icons.mjs），電腦與手機都讀；只給現代外觀，復古 Aero 一律不顯示。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { skinCss } from '../skin-css.mjs'
import { ALIAS, ICONS, MENU_ICON, TAB_ICON, hasIcon, iconShapes, isDangerItem, itemIcon, tabIcon } from '../../ui/lib/chat/line-icons.mjs'
import { ADOPT_LABEL, MENU_KEYS, OP_LABEL, SELF_PULL_LABEL } from '../../ui/lib/partner/partner-ops.mjs'
import { MORE_OWN_KEYS, WINDOW_LABEL, chatGroupItems } from '../../ui/lib/chat/actionbar.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'
import { TABS } from '../../ui/lib/mobile/mobile.mjs'
import { M_TERM_TOGGLE } from '../../ui/lib/term/term-entry.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('圖示本體：只有 path、circle、rect，屬性是 24×24 的數字或路徑；不帶任何樣式或事件屬性', () => {
  const allowed = { path: ['d'], circle: ['cx', 'cy', 'r'], rect: ['x', 'y', 'width', 'height', 'rx'] }
  assert.ok(Object.keys(ICONS).length >= 40)
  for (const [k, shapes] of Object.entries(ICONS)) {
    assert.ok(shapes.length > 0, k)
    for (const [tag, attrs] of shapes) {
      assert.ok(allowed[tag], `${k}：${tag}`)
      for (const [a, v] of Object.entries(attrs)) {
        assert.ok(allowed[tag].includes(a), `${k}：${tag} 的 ${a}`)
        assert.match(v, a === 'd' ? /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/ : /^-?\d+(\.\d+)?$/, `${k}：${a}`)
      }
    }
  }
})

test('複製圖示（#2738）：兩張疊起來的紙；和別的圖一樣只用 path 與 rect、不填色，畫在 24×24 內、離邊至少 2；線寬、線端、顏色由 LineIcon 統一給，不另設', () => {
  const copy = ICONS.copy
  assert.deepEqual(copy.map(([tag]) => tag), ['rect', 'path'], '前面一張（圓角方塊）加後面一張露出來的兩條邊')
  const [, r] = copy[0]
  for (const k of ['x', 'y', 'width', 'height']) assert.ok(Number(r[k]) >= 0)
  assert.ok(Number(r.x) >= 2 && Number(r.y) >= 2 && Number(r.x) + Number(r.width) <= 22 && Number(r.y) + Number(r.height) <= 22, '前面那張在 2～22 內')
  const nums = copy[1][1].d.match(/-?\d+(\.\d+)?/g).map(Number)
  assert.ok(nums.every(n => Math.abs(n) <= 24), '後面那張的數字都不超過 24×24 的範圍（路徑有相對座標，會出現負數）')
  assert.deepEqual(copy.flatMap(([, a]) => Object.keys(a)).filter(k => ['fill', 'stroke', 'stroke-width', 'style', 'class'].includes(k)), [], '不另設顏色、線寬、樣式')
  for (const [k, shapes] of Object.entries(ICONS)) if (k !== 'copy') assert.notDeepEqual(shapes, copy, `${k} 不是複製圖示的重複`)
})

test('開新視窗圖示（#2737）：一個缺右上角的方框加一支朝右上的箭頭；只用 path、不填色，畫在 24×24 內；線寬、線端、顏色由 LineIcon 統一給，不另設', () => {
  const ext = ICONS.external
  assert.ok(ext && hasIcon('external'))
  assert.deepEqual(ext.map(([tag]) => tag), ['path', 'path'], '方框（缺右上角）加箭頭，都是 path')
  for (const [, a] of ext) assert.deepEqual(Object.keys(a), ['d'], '只有 d 一個屬性')
  const nums = ext.flatMap(([, a]) => a.d.match(/-?\d+(\.\d+)?/g).map(Number))
  assert.ok(nums.every(n => Math.abs(n) <= 24), '數字都不超過 24×24 的範圍（路徑有相對座標，會出現負數）')
  assert.match(ext[1][1].d, /^M15 3h6v6M10 14 21 3$/, '箭頭：右上角的直角加一條斜線指向右上')
  assert.deepEqual(ext.flatMap(([, a]) => Object.keys(a)).filter(k => ['fill', 'stroke', 'stroke-width', 'style', 'class'].includes(k)), [], '不另設顏色、線寬、樣式')
  for (const [k, shapes] of Object.entries(ICONS)) if (k !== 'external') assert.notDeepEqual(shapes, ext, `${k} 不是開新視窗圖示的重複`)
})

test('別名與「更多」的三個點：同一個圖不畫兩份；不認得的 key 不畫、不報錯', () => {
  for (const [a, k] of Object.entries(ALIAS)) assert.deepEqual(iconShapes(a), ICONS[k], a)
  const dots = iconShapes('more')
  assert.equal(dots.length, 3)
  assert.ok(dots.every(([tag, at]) => tag === 'circle' && at.fill === 'currentColor'), '唯一用填色的圖示')
  for (const k of ['', 'nope', undefined, null, '__proto__', 'constructor']) assert.deepEqual(iconShapes(k), [], String(k))
  assert.equal(hasIcon('nope'), false)
})

test('選單：夥伴管理的每一項、群組三項、電腦獨有的幾項都有圖示，而且查得到圖；電腦「更多」和手機「⋯」查同一份', () => {
  const keys = [...MENU_KEYS, 'archive', 'unarchive', 'adopt', ...MORE_OWN_KEYS.map(k => k.replace(/^p:/, '')), ...chatGroupItems({ room: true }).map(i => i.key)]
  for (const k of keys) {
    const ic = itemIcon({ key: k, label: '' })
    assert.ok(ic && hasIcon(ic), `${k} → ${ic}`)
    assert.equal(itemIcon({ key: `p:${k}`, label: '' }), ic, `p:${k} 和 ${k} 同一個圖`)
  }
  for (const v of Object.values(MENU_ICON)) assert.ok(hasIcon(v), v)
  // 前台／後台看字；換班接手遇到可接手的終端時字會換成「接手」或「接進收發室」
  assert.equal(itemIcon({ key: 'window', label: WINDOW_LABEL.hide }), 'win_dn')
  assert.equal(itemIcon({ key: 'window', label: WINDOW_LABEL.show }), 'win_up')
  // 和文字常數比對，不看字頭：選單字尾可能多一個「…」
  for (const l of [ADOPT_LABEL, `${ADOPT_LABEL}…`, SELF_PULL_LABEL, `${SELF_PULL_LABEL}…`]) assert.equal(itemIcon({ key: 'p:handover', label: l }), 'adopt', l)
  for (const l of [OP_LABEL.handover, `${OP_LABEL.handover}…`, '接續別的東西']) assert.equal(itemIcon({ key: 'p:handover', label: l }), 'handover', l)
  assert.equal(itemIcon({ key: 'window', label: `${WINDOW_LABEL.hide}…` }), 'win_dn')
  assert.equal(itemIcon({ key: 'window', label: WINDOW_LABEL.idle }), 'win_up', '「前台／後台」這種中性字不算收到後台')
  assert.equal(itemIcon({ key: 'resume', label: '喚醒' }), 'wake')
  assert.equal(itemIcon({ key: 'manage', label: '成員與設定' }), 'members')
  assert.equal(itemIcon({ key: 'nope' }), '')
  assert.equal(itemIcon(null), '')
  // 移除是危險動作（紅色）
  assert.equal(isDangerItem({ key: 'p:remove' }), true)
  assert.equal(isDangerItem({ key: 'remove' }), true)
  assert.equal(isDangerItem({ key: 'close' }), false)
})

test('電腦「更多」與手機「⋯」的範本都用 itemIcon 畫圖示（同一個 key 對到同一個圖）', () => {
  const ab = read('ui/lib/chat/actionbar.mjs')
  const more = ab.slice(ab.indexOf("name: 'MoreMenuButton'"), ab.indexOf("export const ActionBar"))
  assert.match(more, /<line-icon class="mi-ic"[^>]*:name="iconOf\(it\)"/)
  assert.match(more, /iconOf: itemIcon/)
  const ops = ab.slice(ab.indexOf("name: 'OpsMenuButton'"), ab.indexOf("name: 'MoreMenuButton'"))
  assert.doesNotMatch(ops, /line-icon/, '復古 Aero 的「管理」選單不動')
})

test('設定列表每一類、使用指引、手機四大分頁、終端與訊息切換都有圖示', () => {
  for (const c of SETTING_CATS) assert.ok(hasIcon(c.key), c.key)
  assert.ok(hasIcon('guide'))
  assert.deepEqual(TABS.map(tabIcon), ['partners', 'chats', 'settings', 'notice'])
  for (const t of TABS) assert.ok(hasIcon(TAB_ICON[t]), t)
  assert.equal(tabIcon('page'), '', '第四格暫放內頁時沒有圖示')
  assert.equal(M_TERM_TOGGLE.toTerm.line, 'term')
  assert.equal(M_TERM_TOGGLE.toChat.line, 'msg')
  assert.ok(hasIcon('term') && hasIcon('msg'))
})

test('輸入框工具列：每一顆在原本的彩色圖後面加線條圖示（Aero 的圖原樣保留）', () => {
  const cp = jsSource('ui/lib/chat/chatpane.mjs')
  for (const [label, key] of [['表情符號', 'emoji'], ['傳送震動', 'nudge'], ['傳照片', 'photo'], ['傳送檔案', 'file'], ['截圖', 'shot']]) {
    const i = cp.indexOf(`aria-label="${label}"`)
    const seg = cp.slice(i, cp.indexOf('</button>', i))
    assert.match(seg, /<svg [^]*?<\/svg>\s*<line-icon name="/, label)
    assert.ok(seg.includes(`<line-icon name="${key}">`), label)
  }
  for (const key of ['call', 'dict', 'mic']) assert.ok(cp.includes(`<line-icon name="${key}"></line-icon>`), key)
})

test('復古 Aero 零差異：style.css 把 .lic 一律藏起來；新的現代規則都限定在 :root[data-skin="modern"]', () => {
  assert.match(styleCss(), /\n\.lic\{display:none\}\n/)
  const css = skinCss('modern')
  const part = css.slice(css.lastIndexOf('/*', css.indexOf('#1461 線條圖示'))).replace(/\/\*[\s\S]*?\*\//g, '')
  const sels = [...part.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(m => m[1].split(',')).map(s => s.trim()).filter(s => s && s !== ':root[data-skin="modern"]')
  assert.ok(sels.length > 10)
  for (const s of sels) assert.ok(s.startsWith(':root[data-skin="modern"] '), s)
  assert.match(part, /:root\[data-skin="modern"\] \.lic\{display:inline-block/)
})

test('每個用到 <line-icon> 的頁面都有註冊元件', () => {
  for (const [page, js] of [['pages/list/list.html', 'pages/list/list.js'], ['pages/m/m.html', 'pages/m/m.js'], ['pages/chat/chat.html', 'pages/chat/chat.js'], ['pages/panel/panel.html', 'pages/panel/panel.js']]) {
    const src = read(`ui/${js}`)
    assert.match(src, /import \{ LineIcon[^}]*\} from '\.\.\/\.\.\/lib\/chat\/line-icons\.mjs'/, js)
    assert.match(src, /app\.component\('line-icon', LineIcon\)/, js)
    void page
  }
})

// ---- #1710：第四格換成設定的某一頁時，分頁列也要有那一頁的圖示（和設定清單同一份對應）----
import { MOBILE_SETTING_KEYS, mobileSettingRows, settingIcon } from '../../ui/lib/mobile/mobile-settings.mjs'
import { guidePage, launchPage, pageIcon, settingPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { styleCss } from '../helpers/ui-css.mjs'

test('第四格圖示：設定清單的每一頁（從來源 MOBILE_SETTING_KEYS 列舉，不寫死）都對得到存在的圖，且和設定清單那一列同一個', () => {
  const rows = mobileSettingRows({})
  assert.deepEqual(rows.map(r => r.key), MOBILE_SETTING_KEYS)
  for (const r of rows) {
    assert.ok(r.lic, `${r.key} 設定清單沒給圖示`)
    assert.ok(hasIcon(r.lic), `${r.key}：圖示 ${r.lic} 不存在`)
    const page = settingPage(r.key) ?? { kind: 'acct' }   // 設備、帳號是同一個內頁，依切換分頁決定
    const icon = pageIcon(page, r.key === 'accounts' ? 'accounts' : 'devices')
    assert.equal(icon, r.lic, `${r.key}：分頁列和設定清單要同一個圖示`)
    assert.equal(settingIcon(r.key), r.lic)
  }
})

test('第四格圖示：使用指引、開新夥伴也有圖；沒有內頁或不合法的內頁不畫', () => {
  for (const p of [guidePage(), guidePage('x'), launchPage(1), launchPage(2)]) assert.ok(hasIcon(pageIcon(p)), JSON.stringify(p))
  assert.equal(pageIcon(null), '')
  assert.equal(pageIcon({ kind: 'setting', cat: 'nope' }), '')
  assert.equal(settingIcon('nope'), '')
})

test('第四格圖示：新增設定頁卻沒給圖示會紅（拿掉任何一個圖就會被抓到）', () => {
  for (const k of MOBILE_SETTING_KEYS) assert.ok(hasIcon(settingIcon(k)), `設定頁 ${k} 沒有圖示：到 line-icons.mjs 補一個同名的圖`)
})

test('第四格圖示：畫面接線，分頁列用 tabIconOf、設定清單用 r.lic，樣式沿用前三格的 m-tab-ic', () => {
  const m = read('ui/pages/m/m.html'), js = jsSource('ui/pages/m/m.js')
  assert.match(js, /const tabIconOf = t => \(t === PAGE_TAB \? pageIcon\(/)
})
