// 手機「設定」分類列表（#262，對應電腦版 #67）：分類、摘要文字、導覽狀態。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MOBILE_CAT_TITLE, MOBILE_SETTING_KEYS, SETTING_SHEET_KEYS, mobileSettingRows, mobileSettingTitle } from '../../ui/lib/mobile/mobile-settings.mjs'
import { settingPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { SETTING_CATS, catSummary } from '../../ui/lib/settings/settings-cats.mjs'
import { notifySummary } from '../../ui/lib/settings/prefs.mjs'
const THIS = fileURLToPath(import.meta.url), NAME = 'mobile' + 'CatSummary'
import { normalizeNav, pageNav, tabNav } from '../../ui/lib/mobile/mobile.mjs'; import { jsSource } from '../helpers/js-module.mjs'

test('分類：只放手機有的設定，鍵、名稱、圖示都沿用電腦版的分類定義', () => {
  assert.deepEqual(MOBILE_SETTING_KEYS, ['me', 'devices', 'accounts', 'advanced', 'cloud', 'look', 'notify', 'update', 'about'])   // #2923：進階設定排在帳號後；0.2.18：外觀（復古 Aero／現代）在雲端代理之後，和電腦版同一個順序   // #268、#650：設備與帳號拆成兩列，順序與電腦版一致；#756：雲端代理獨立一列
  assert.deepEqual(SETTING_SHEET_KEYS, ['me', 'advanced', 'cloud', 'look', 'notify', 'update', 'about'])
  assert.ok(!MOBILE_SETTING_KEYS.includes('known'), '認得的電腦已併進設備頁')
  const rows = mobileSettingRows({})
  assert.deepEqual(rows.map(r => r.key), MOBILE_SETTING_KEYS)
  for (const r of rows) {
    const c = SETTING_CATS.find(x => x.key === r.key)
    assert.ok(c, `${r.key} 不在電腦版分類裡`)   // 雲端代理也是：電腦版、手機都自己一類，標題與圖示同一份
    assert.equal(r.title, MOBILE_CAT_TITLE[r.key] ?? c.title, '手機只改 notify 的標題'); assert.equal(r.icon, c.icon)
    assert.ok(r.icon.length > 0)
  }
  assert.equal(mobileSettingTitle('notify'), '提醒與聲音', '不和「通知」分頁撞名（#895；0.2.18 起電腦版同名）'); assert.deepEqual(MOBILE_CAT_TITLE, {}, '手機不再另外改名'); assert.ok(!mobileSettingRows({}).some(r => r.title === '通知'))
  assert.equal(SETTING_CATS.find(x => x.key === 'notify').title, '提醒與聲音', '電腦版同一個名字（0.2.18 起不叫「通知」，免得和通知分頁撞名）')
  assert.equal(mobileSettingTitle('nope'), '')
})

// 手機的一列摘要（和電腦版同一個 catSummary，#1763-12）
const rowSummary = (key, s) => mobileSettingRows(s).find(r => r.key === key).summary

test('摘要：每列一行目前值；欄位缺少不丟錯', () => {
  assert.equal(rowSummary('me', { name: '擁有者', hasUpload: true }), '擁有者、已上傳大頭貼')
  assert.equal(rowSummary('me', { name: '  ', hasUpload: false }), '自動產生的大頭貼')
  assert.equal(rowSummary('notify', { vibrateNudge: true, vibrateMsg: false }), '對方傳震動時震動：開、新訊息輕震：關')
  assert.equal(rowSummary('update', { updateEnabled: true, autoUpdate: true }), '自動檢查：開')
  assert.equal(rowSummary('update', { updateEnabled: true, autoUpdate: false }), '自動檢查：關')
  assert.equal(rowSummary('update', { updateEnabled: false, autoUpdate: true }), '這個版本不提供自動檢查')
  assert.equal(rowSummary('about', { version: '0.1.72' }), '版本 0.1.72')
  assert.equal(rowSummary('about', {}), '版本')
  assert.equal(rowSummary('devices', { devices: [{ online: true }, { online: false }, { online: true }] }), '3 台設備，2 台在線')
  assert.equal(rowSummary('devices', {}), '還沒有設備')
  for (const r of mobileSettingRows()) assert.equal(typeof r.summary, 'string')
})

test('手機與電腦共用同一個摘要函式：同一輸入的手機列與電腦摘要一字不差（設備、雲端代理、關於、個人不含名字、更新開關）', () => {
  const devs = [{ online: true }, { online: false }]
  assert.equal(rowSummary('devices', { devices: devs }), catSummary('devices', { devices: devs }))
  assert.equal(rowSummary('cloud', {}), catSummary('cloud', {}))
  assert.equal(rowSummary('about', { version: '0.2.40' }), catSummary('about', { version: '0.2.40' }))
  assert.equal(rowSummary('me', { hasUpload: true }), catSummary('me', { hasUpload: true }))
  assert.equal(rowSummary('accounts', { accountCount: 3 }), catSummary('accounts', { accountCount: 3 }))
  for (const on of [true, false]) assert.equal(rowSummary('update', { updateEnabled: true, autoUpdate: on }), catSummary('update', { autoCheck: on }))
})

test('手機專屬的說法：帳號 0 個、外觀只列外觀名、震動、更新三句（Play 版）；電腦版不受影響', () => {
  assert.equal(rowSummary('accounts', { accountCurrent: 'a@b.c' }), '各家 AI 的帳號與額度', '手機帳號 0 個不列使用中的帳號')
  assert.equal(catSummary('accounts', { accountCurrent: 'a@b.c' }), '使用中：a@b.c（還沒加入帳號庫）', '電腦版照舊')
  assert.equal(rowSummary('accounts', { accountCount: 2, accountCurrent: 'a@b.c' }), '2 個 Claude 帳號')
  assert.equal(rowSummary('look', { skin: 'modern', mode: 'merged' }), '現代 Flat')
  assert.equal(rowSummary('look', {}), '復古 Aero')
  assert.ok(catSummary('look', { skin: 'modern', mode: 'merged' }).includes('自訂（Aero 風）'))
  assert.equal(rowSummary('notify', { vibrateNudge: false, vibrateMsg: true }), '對方傳震動時震動：關、新訊息輕震：開')
  assert.equal(catSummary('notify', { notify: { toast: true }, vibrateNudge: true }), notifySummary({ toast: true }), '電腦版不讀手機的震動欄位')
  assert.equal(catSummary('update', { autoCheck: true, updateEnabled: false, updateText: '不應出現' }), '自動檢查：開', '電腦版不讀手機的更新欄位')
  assert.equal(catSummary('update', { updateEnabled: false, updateText: '給手機的句子' }, { mobile: true }), '給手機的句子')
})

test('手機的邊角輸入與守門（#1763-12 加固）：帳號數壞值、個人不漏電腦句、更新預設句、未知鍵、autoUpdate 優先', () => {
  // 帳號數：不是整數一律當 0 個（既有行為）
  for (const bad of [1.5, NaN, '2']) assert.equal(rowSummary('accounts', { accountCount: bad }), '各家 AI 的帳號與額度', String(bad))
  assert.equal(rowSummary('accounts', { accountCount: -1 }), '-1 個 Claude 帳號', '-1 是整數且非 0，照舊行為直接帶進句子（既有行為，不在這張修）')
  assert.ok(!catSummary('me', { nowPlayingOn: true }, { mobile: true }).includes('顯示正在聽的歌'), '手機不漏電腦才有的那一句')
  assert.ok(catSummary('me', { nowPlayingOn: true }).includes('顯示正在聽的歌'), '電腦版照舊')
  assert.equal(catSummary('update', { updateEnabled: false }, { mobile: true }), '這個版本不提供自動檢查')
  assert.equal(catSummary('update', { updateEnabled: false, updateText: '' }, { mobile: true }), '這個版本不提供自動檢查', '空字串也退回預設句')
  assert.equal(catSummary('me', {}, null), '自動產生的大頭貼', 'opts 傳 null 不丟錯')
  // 舊的 mobileCatSummary 對未知鍵回空字串；手機列只走固定八類，不會走到未知鍵，這裡鎖住共用函式的現行行為
  assert.equal(catSummary('nope', {}, { mobile: true }), '')
  // 手機的 autoUpdate 蓋過 autoCheck
  assert.equal(rowSummary('update', { updateEnabled: true, autoUpdate: true, autoCheck: false }), '自動檢查：開')
  assert.equal(rowSummary('update', { updateEnabled: true, autoUpdate: false, autoCheck: true }), '自動檢查：關')
})

// 這支只防「舊函式名回來」（只 grep 名字）；不宣稱防第二份實作——那由上面「同一輸入手機與電腦同字」那支守
test('#1763-12：手機另寫的那份摘要函式已併進 catSummary，舊函式名不准回來', () => {
  const found = []
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'vendor') walk(p) } else if (p !== THIS && /\.(m?js|html|md)$/.test(e.name) && fs.readFileSync(p, 'utf8').includes(NAME)) found.push(p)
    }
  }
  walk(fileURLToPath(new URL('../../ui', import.meta.url))); walk(path.resolve(path.dirname(THIS), '..'))
  assert.deepEqual(found, [])
})

test('導覽：分類頁是內頁（#461，蓋在設定分頁上）；沒有的分類、壞資料退回設定分頁', () => {
  assert.deepEqual(settingPage('update'), { kind: 'setting', cat: 'update' })
  assert.equal(settingPage('nope'), null)
  assert.deepEqual(normalizeNav({ sheet: 'setting', cat: 'about' }), pageNav(settingPage('about')), '舊的滿版層記錄轉成內頁')
  for (const bad of [{ sheet: 'setting' }, { sheet: 'setting', cat: 'devices' }, { sheet: 'setting', cat: 5 }]) assert.deepEqual(normalizeNav(bad), tabNav('me'), JSON.stringify(bad))
})

test('設備與帳號（#268）：設定列表點了開名單設備卡「選項」的同一頁，不是設定的滿版頁；兩個入口並存', () => {
  assert.equal(settingPage('devices'), null, '沒有設定的一般分類頁')
  assert.equal(settingPage('accounts'), null, '帳號也沒有設定的一般分類頁')
  const js = jsSource('ui/pages/m/m.js')
  assert.match(js, /const openSetting = key => \{ if \(ACCT_SETTING_KEYS\.includes\(key\)\) void openAcct\(\{ tab: key \}\); else askBeforeLeave\(settingPage\(key\), \(\) => fourthNav\.openPage\(settingPage\(key\)\)\) \}/)
  assert.match(js, /devices: acctDevs\.value, accountCount:/, '摘要用同一份設備列表與帳號數')
  assert.match(js, /const tabLabel = t => tabLabelOf\(t, pageTabName\(fourthPage\.value\) \|\| fourthTitle\.value\)/, '第四格有內頁時，分頁字是內頁的標題（fourthTitle，#1429）；進階設定的某一家維持「進階設定」（#2923）')
  assert.match(js, /const fourthTitle = computed\(/)
})
