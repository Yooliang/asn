// 設定的分類列表＋設定聊天窗：分類定義、摘要文字（純邏輯）、設定表單元件（真的用 Vue 轉成 HTML 看內容）、
// 樞紐接得住元件送的每個指令，以及畫面接線的守門（設定不再用彈出對話框，改成跟好友聊天窗同一套）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { SETTING_CATS, SETTING_KEYS, catByKey, catSummary, normalizeCatKey } from '../../ui/lib/settings/settings-cats.mjs'
import { SETTING_OPS, SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { closesDialog } from '../../ui/lib/core/dialog.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { srcModule } from '../helpers/rs-module.mjs'
import { styleCss } from '../helpers/ui-css.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { NOTICE_API } from '../../ui/lib/settings/notice-prefs.mjs'
import { host, setHost, makeHost } from '../../ui/lib/core/host.mjs'

const realHost = host

const COLLAB_LIST = { defaults: { ask: 10, exec: 3 }, rows: [{ member: 'x:00000000-0000-4000-8000-000000000001', name: '王小姐', ai_name: '財務', partner_id: 'p_00000000000000000001', ask: 2, exec: 0, empty: ['exec'], empty_at: '2026-12-22T10:00:00Z', room: 'g1' }] }

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('分類：十二類（設備與帳號拆成設備、帳號；進階設定排在帳號後、安全性排在進階設定後、協作排在安全性後、啟動設定拿掉（#5998）；雲端代理併進設備頁；語音併進提醒與聲音；通知設定排在它後面；用量搬進設備詳情頁）、順序與鍵固定、標題與圖示都有、鍵不重複', () => {
  assert.deepEqual(SETTING_KEYS, ['me', 'devices', 'accounts', 'advanced', 'security', 'collab', 'look', 'notify', 'notices', 'window', 'update', 'about'])
  assert.deepEqual(SETTING_CATS.map(c => c.title), ['個人', '設備', '帳號', '進階設定', '安全性', '協作', '外觀', '提醒與聲音', '通知設定', '視窗與系統匣', '更新', '關於'])
  assert.equal(catByKey('usage').key, 'devices', '舊的「用量」入口指到設備頁')
  assert.equal(normalizeCatKey('usage'), 'devices')
  assert.equal(new Set(SETTING_KEYS).size, SETTING_CATS.length)
  for (const c of SETTING_CATS) assert.ok(/^M[0-9A-Za-z .,-]+$/.test(c.icon), `${c.key} 圖示`)
  assert.equal(catByKey('voice').title, '提醒與聲音', '舊的「語音」入口指到提醒與聲音')
  assert.equal(catByKey('launch').key, 'advanced', '#5998 舊的「啟動設定」入口指到進階設定')
  assert.equal(catByKey('nope'), null)
})

test('摘要：每一類都有一行文字，缺欄位不丟錯', () => {
  for (const c of SETTING_CATS) {
    assert.doesNotThrow(() => catSummary(c.key, {}), c.key)
    assert.doesNotThrow(() => catSummary(c.key), c.key)
    assert.ok(catSummary(c.key, {}).trim(), `${c.key} 摘要不空`)
    assert.ok(!catSummary(c.key, {}).includes('\n'), `${c.key} 只有一行`)
  }
  assert.equal(catSummary('nope', {}), '')
})

test('摘要：照目前的值顯示', () => {
  assert.equal(catSummary('me', { hasUpload: true }), '已上傳大頭貼')
  assert.equal(catSummary('me', { hasUpload: false }), '自動產生的大頭貼')
  assert.equal(catSummary('devices', { accountCount: 0 }), '還沒有設備')
  assert.equal(catSummary('accounts', { accountCount: 0 }), '還沒有加入過帳號')
  assert.equal(catSummary('devices', { devices: [{ online: true }], accountCount: 2, accountCurrent: 'a@x.test' }), '1 台設備，1 台在線')
  assert.equal(catSummary('accounts', { devices: [{ online: true }], accountCount: 2, accountCurrent: 'a@x.test' }), '2 個帳號，使用中：a@x.test')
  const look = catSummary('look', { frame: 'native', mode: 'merged', dpMode: 'side', toolbar: 'top', bubble: 'bubble', tabDim: 'device', groupDim: 'status' })
  assert.ok(look.includes('Windows 原生'), look)
  assert.ok(look.includes('分頁依設備、分組依狀態'), look)
  assert.equal(catSummary('notify', { notify: { toast: true, msg: true, nudge: false, file: false } }), '右下角通知、通知聲音、自動念：關')
  assert.equal(catSummary('notify', { notify: { toast: false, msg: false, nudge: false, file: false }, ttsAuto: true }), '全部關閉、自動念：開')
  assert.equal(catSummary('voice', { voiceEnabled: false, notify: { toast: true } }), '右下角通知、念出訊息尚未啟用')
  assert.equal(catSummary('window', { closeTo: 'tray', trayOk: true, autostartSupported: true, autostartOn: true }), '關閉時縮到系統匣、開機啟動：開')
  assert.equal(catSummary('window', { closeTo: 'tray', trayOk: false, autostartSupported: false }), '關閉時結束程式', '建不起系統匣＝一律結束')
  assert.equal(catSummary('launch', { maxPerHour: 6, cwdCount: 3 }), catSummary('advanced'), '#5998 舊鍵照進階設定')
  assert.equal(catSummary('security'), '別的設備能對你的電腦做什麼')
  assert.equal(catSummary('update', { autoCheck: true }), '自動檢查：開')
  assert.equal(catSummary('about', { version: '0.1.9' }), '版本 0.1.9')
})

test('對話框元件還在（開新夥伴失敗提示用）：只有 Esc 會關；別的元件已處理過的 Esc 不重複處理', () => {
  assert.equal(closesDialog({ key: 'Escape' }), true)
  assert.equal(closesDialog({ key: 'Enter' }), false)
  assert.equal(closesDialog({ key: 'Escape', defaultPrevented: true }), false)
  assert.equal(closesDialog(null), false)
})

// ---------- 設定表單元件：用 Vue 真的轉成 HTML ----------
const fullState = () => ({
  status: 'online', hasUpload: false, avBusy: false, avMsg: '',
  notify: { toast: true, msg: true, nudge: true, file: true }, frame: 'custom', mode: 'merged', dpMode: 'left', toolbar: 'top', bubble: 'none', tabDim: 'device', groupDim: 'status',
  voice: { cfg: { tts_voice: '', tts_auto: false, stt_lang: 'zh', stt_model: 'base' }, enabled: true, voices: [{ id: 'v1', label: '曉曉' }], sttReady: false, installBusy: false, note: '尚未安裝' },
  accounts: {
    list: [{ email: 'a@b.c', plan: 'Max', current: true, saved: true }, { email: 'p@b.c', plan: '', current: false, saved: true }],
    current: { email: 'a@b.c', plan: 'Max', current: true, saved: true }, codexLine: 'x@openai.test · plus',
    busy: false, confirmDel: '', msg: '', trustOwn: false,
    remote: { node: 'W', devices: [{ key: 'W', label: '工作機' }], list: [{ vendor: 'claude', email: 'w@b.c', plan: 'pro', current: false }], loading: false, busy: false, msg: '' },
  },
  closeTo: 'tray', trayOk: true, autostart: { supported: true, on: false, busy: false },
  autoCheck: true, upd: { checking: false, installing: false, manual: '', status: { tone: 'ok', head: '已是最新版', lines: ['目前版本 9.9.9', '最後檢查：今天 14:03'] } },
  launch: { tools: [{ id: 'claude', label: 'Claude Code', installed: true, version: '2.0', installHint: '', view: { latest: { kind: 'ok', text: '已是最新版' }, login: { kind: 'in', text: '已登入' } } }, { id: 'gemini', label: 'Gemini', installed: false, version: '', installHint: '先安裝 Gemini CLI' }], maxPerHour: 6, cwdList: ['D:/a', 'D:/b'], cwdSuggest: ['D:/c'], cwdMsg: '' },
  usage: { loading: false, error: '', updated: '14:05', data: { empty: '', unpriced: '', priceLine: '價目依 Anthropic 官方公開定價（2026-10-22 抄錄）', periods: [{ key: 'today', label: '今天', cost: '$1.20', tokens: '3,000', messages: 2, detail: '輸入 1', models: [{ model: 'claude-opus-4-5', cost: '$1.20', tokens: '3,000', messages: 2, priced: true }] }] } },
  version: '9.9.9',
  devices: [
    { key: 'H', label: '家用機', self: true, kind: '電腦', online: true, onlineText: '在線', reportedText: '', empty: '', vendors: [
      { key: 'claude', label: 'Claude', account: 'a@b.c · Max', reported: true, extra: '', accounts: [{ email: 'a@b.c', plan: 'Max', current: true }], switchable: false, switchHint: '' },
      { key: 'codex', label: 'OpenAI（Codex）', account: 'x@openai.test · plus', reported: true, extra: '', accounts: [{ email: 'x@openai.test · plus', plan: '', current: true }], switchable: false, switchHint: '' }] },
    { key: 'W', label: '工作機', self: false, kind: '電腦', online: true, onlineText: '在線', reportedText: '帳號最後回報：3 分鐘前', empty: '', vendors: [
      { key: 'claude', label: 'Claude', account: 'w@b.c · pro', reported: true, extra: '另有 1 個帳號：z@b.c', accounts: [{ email: 'w@b.c', plan: 'pro', current: true }, { email: 'z@b.c', plan: '', current: false }], switchable: true, switchHint: '' },
      { key: 'codex', label: 'OpenAI（Codex）', account: '未回報', reported: false, extra: '', accounts: [], switchable: false, switchHint: '' }] },
    { key: 'P', label: '手機一號', self: false, kind: '手機', online: false, onlineText: '離線', reportedText: '', empty: '這台設備還沒有回報任何廠商', vendors: [] },
  ],
})
const AV = 'data:image/png;base64,AAAA'
const noticeApi = { status: async () => ({ signed_in: true }), getNoticePrefs: async () => [], setNoticePref: async () => [] }
const profileApi = { status: async () => ({ signed_in: false, email: '' }), accountInfo: async () => null }
const mountCat = (catKey, st = fullState(), extra = {}) => mountComponent(SettingsPanel, { st, catKey, meAv: AV, profileApi, ...extra }, { provide: [[NOTICE_API, noticeApi]] })
const withCat = async (catKey, st, fn, extra) => {
  const m = mountCat(catKey, st ?? fullState(), extra)
  try { await m.nextTick(); return await fn(m) } finally { m.unmount() }
}
// 使用者看得到或讀得到的字：文字內容＋輸入框／按鈕的 aria-label、placeholder、title
const seen = (m) => {
  const attrs = m.findAll('[aria-label],[placeholder],[title]').flatMap((el) => ['aria-label', 'placeholder', 'title'].map((a) => el.getAttribute(a)).filter(Boolean))
  return `${m.container.textContent}\n${attrs.join('\n')}`
}
const checks = (m) => m.findAll('[role="switch"]').map((el) => [el.getAttribute('aria-label'), el.getAttribute('aria-checked') === 'true'])

test('設定表單：每一類都轉得出來，各類原本的項目都在', async () => {
  const want = {
    me: ['登入狀態', '尚未登入', '用 Google 登入', '用 GitHub 登入', '我的名字', '個人訊息', '點一下換大頭貼'],
    devices: ['家用機', '工作機', '手機一號', '在線'],
    accounts: ['現在讀不到帳號列表'],
    advanced: ['換帳號、交接、提示、外掛', '與 ASN 互通'],
    security: ['僅限這台電腦', '別的設備一小時最多替這台開', '可以開新夥伴的資料夾'],
    collab: ['別人用你的 AI：預設可用額度', '用完了、需要補', '王小姐 · 問「財務」'],
    look: ['視窗外框', '視窗模式', '頭像模式', '工具列位置', '文字底色', '分頁依', '分組依'],
    notify: ['右下角通知', '通知聲音', '震動聲音', '收到檔案聲音', '念出訊息的聲音', '收到新訊息自動念', '語音輸入的語言', '語音辨識模型', '下載語音辨識', '曉曉', '尚未安裝'],
    notices: ['終端服務中斷與接回', '換班接手等太久', '不能調整'],
    window: ['關閉視窗時', '登入時自動啟動 ASN'],
    update: ['自動檢查更新', '立即檢查', '已是最新版', '目前版本 9.9.9', '最後檢查：今天 14:03', '版本更新記錄'],
    about: ['版本 9.9.9'],
  }
  assert.deepEqual(Object.keys(want), SETTING_KEYS, '每一類都有檢查')
  for (const [key, words] of Object.entries(want)) {
    if (key === 'collab') setHost(makeHost({ core: { invoke: async (cmd, a) => (cmd === 'relay_group' && a.action === 'group_card_empty_list' ? COLLAB_LIST : null) } }))
    try { await withCat(key, undefined, async (m) => {
      if (key === 'notices' || key === 'collab') { for (let i = 0; i < 3; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
      if (key === 'me') await waitFor(() => m.container.textContent.includes('尚未登入'), { what: '登入狀態' })
      const html = seen(m)
      for (const w of words) assert.ok(html.includes(w), `${key} 少了「${w}」`)
      for (const [other, ow] of Object.entries(want)) if (other !== key && other !== 'about') assert.ok(!html.includes(ow.at(-1)), `${key} 混進了 ${other} 的「${ow.at(-1)}」`)
    }) } finally { setHost(realHost) }
  }
})

test('設定表單：照目前的值顯示（選中項、勾選、數字、文字）', async () => {
  const st = fullState()
  st.frame = 'native'; st.dpMode = 'right'; st.autostart.on = true; st.launch.maxPerHour = 9; st.hasUpload = true
  await withCat('look', st, (m) => {
    assert.equal(m.find('.asn-segmented[aria-label="視窗外框"] .asn-seg[aria-checked="true"]').getAttribute('data-value'), 'native')
    assert.equal(m.find('.asn-segmented[aria-label="頭像模式"] .asn-seg[aria-checked="true"]').getAttribute('data-value'), 'right')
  })
  await withCat('window', st, (m) => assert.ok(m.findAll('button.asn-toggle[role=switch]').some((el) => el.getAttribute('aria-label') === '登入時自動啟動 ASN' && el.getAttribute('aria-checked') === 'true'), '登入時自動啟動開著（#2718）'))
  await withCat('security', st, (m) => {
    assert.equal(m.find('input[type=number]').value, '9')
    const text = m.container.textContent
    const rows = m.findAll('span').map((el) => el.textContent)
    assert.ok(rows.includes('D:/a') && rows.includes('D:/b') && text.includes('建議：D:/c'), '清單一列一個資料夾、建議列照顯示')
  })
  await withCat('me', st, (m) => assert.ok(seen(m).includes('改回自動產生')))
  const off = fullState(); off.trayOk = false; off.autostart.supported = false; off.voice.enabled = false
  await withCat('window', off, (m) => {
    assert.ok(seen(m).includes('建不起系統匣圖示'))
    assert.ok(!seen(m).includes('登入時自動啟動'))
  })
  // 視窗與系統匣不再放任何命令列（寄信指令、密碼小幫手的設定指令）
  await withCat('window', undefined, (m) => {
    const win = seen(m)
    assert.ok(win.includes('關閉視窗時'), '視窗與系統匣分類有渲染')
    assertNoEl(m, 'code')
    // 查整份 HTML（含隱藏的屬性、data-*），不只看使用者看得到的字
    const raw = m.container.innerHTML
    for (const bad of ['寄信指令', '密碼小幫手', 'asn-cli', 'SSH_ASKPASS']) assert.ok(!raw.includes(bad) && !win.includes(bad), `視窗與系統匣不該出現「${bad}」`)
  })
  await withCat('advanced:claude', undefined, (m) => {
    assert.ok(seen(m).includes('Claude Code'), '#5998 工具那一列在進階設定 Claude')
    assertNoEl(m, 'details.set-adv', '#3821：工具清單底下不再有「進階」')
    for (const bad of ['密碼小幫手', 'SSH_ASKPASS', 'GIT_ASKPASS', '複製路徑']) assert.ok(!m.container.innerHTML.includes(bad), bad)
  })
  await withCat('notify', off, (m) => assert.ok(seen(m).includes('念出訊息要由維護者在後台啟用')))
})

test('設定表單：通知四個開關照目前的值顯示', async () => {
  const st = fullState(); st.notify = { toast: false, msg: true, nudge: false, file: true }
  await withCat('notify', st, (m) => {
    assert.deepEqual(checks(m), [['右下角通知', false], ['通知聲音', true], ['震動聲音', false], ['收到檔案聲音', true], ['收到新訊息自動念', false]])
    assert.ok(!seen(m).includes('音效'))
  })
})

test('設定表單：認不得的類別不顯示任何表單項目', async () => {
  await withCat('nope', undefined, (m) => {
    assert.ok(m.find('.settings'), '認不得的類別仍渲染設定外框（不是整個沒掛起來才查不到表單）')
    assert.equal(m.findAll('select,input,textarea,button').length, 0)
  })
})

test('守門：元件送出的每個指令，樞紐的 applySetting 都接得住；元件裡 act 的每個 op 都在清單裡', async () => {
  const shell = fs.readFileSync(new URL('../../ui/lib/settings/settings-panel.mjs', import.meta.url), 'utf8')
  const detail = fs.readFileSync(new URL('../../ui/parts/device-detail.mjs', import.meta.url), 'utf8')
  const desk = ['device-desk', 'deepseek-balance', 'minimax-accounts', 'pi-logins'].map(part => fs.readFileSync(new URL(`../../ui/parts/${part}.mjs`, import.meta.url), 'utf8')).join('\n')
  const comp = shell + '\n' + detail + '\n' + desk
  const tree = fs.readFileSync(new URL('../../ui/lib/tasks/task-tree-view.mjs', import.meta.url), 'utf8')
  assert.match(comp, /<task-tree[^>]*@act="act"/, '設定頁把樹的 act 接到同一個 act')
  assert.match(comp, /@pick="p => act\(p\.key, p\.value\)"/, '設定頁把外觀選單的 pick 接到 act')
  const { lookItems } = await import('../../ui/parts/look-panel.mjs'), { LOOK_CUSTOM } = await import('../../ui/lib/settings/look-info.mjs'), { capsDesktop } = await import('../../ui/shells/caps-desktop.mjs')
  const look = fs.readFileSync(new URL('../../ui/parts/look-panel.mjs', import.meta.url), 'utf8')
  const used = new Set([...comp.matchAll(/act\('([a-zA-Z-]+)'/g), ...tree.matchAll(/emit\('act', *'([a-zA-Z-]+)'/g), ...look.matchAll(/emit\('pick', *\{ *key: *'([a-zA-Z-]+)'/g)].map(m => m[1]).concat(lookItems(capsDesktop, LOOK_CUSTOM.desktop).map(i => i.key)))
  assert.deepEqual([...used].sort(), [...SETTING_OPS].sort(), '元件實際送出的 op 與 SETTING_OPS 一致')
  const hub = jsSource('ui/pages/list/list.js')
  const fn = hub.slice(hub.indexOf('const applySetting'), hub.indexOf('const pushSettings'))
  for (const op of SETTING_OPS) assert.ok(fn.includes(`case '${op}'`), `applySetting 缺 ${op}`)
  assert.ok(fn.includes("case 'avatar-upload'"), '分離視窗裁好的大頭貼也由樞紐上傳')
})

test('守門：每個舊設定項目的行為綁定都還在（改走樞紐指令，存檔欄位不變）', () => {
  const hub = jsSource('ui/pages/list/list.js')
  for (const k of ['setFrame(value)', 'setMode(value)', 'setTabDim(value)', 'saveVoice(value)', 'installFromSettings()', 'accounts.switchTo(value)', 'accounts.remove(value)', 'accounts.remoteSwitch(', 'accounts.setAllowSwitch(',
    'setCloseTo(value)', 'setAutostart(', 'checkUpdate(true)', 'saveLaunchPrefs(', 'addLaunchCwd()', 'removeLaunchCwd(', 'addSuggestedCwd(', 'removeAvatar()', 'notifyWith(notifyPrefs.value', 'normalizeDpMode(value)', 'normalizeBubble(value)']) {
    assert.ok(hub.includes(k), `樞紐缺 ${k}`)
  }
  for (const f of ['notify: notifyPrefs.value', 'frame: frame.value', 'closeTo: closeTo.value', 'autoUpdate: autoCheck.value', 'tabDim: dims.tabDim', 'groupDim: dims.groupDim', 'winMode: ui.mode', 'dpMode: ui.dpMode', 'bubble: ui.bubble', 'toolbar: ui.toolbar', 'splitSize: sizes.split', 'mergedSize: sizes.merged']) {
    assert.ok(hub.includes(f), `存檔欄位 ${f}`)
  }
})

test('守門：設定不再用彈出對話框，點分類列表的一項就開設定聊天窗；設定頁本身只剩分類列表', () => {
  const html = read('pages/list/list.html'), js = jsSource('ui/pages/list/list.js')
  const list = /<div class="list cat-list"[\s\S]*?<\/ul>/.exec(html)[0]
  assert.ok(!/<select|<input|<textarea/.test(list), '設定頁本身沒有表單控制項')
  assert.ok(list.includes("openPanel('setting', c.key)") && list.includes('catSub(c.key)'))
  assert.ok(!/openSettingDlg|dlg\.kind|dlg\.key|closeDlg|dlgTitle/.test(html + js), '舊的對話框接線都拿掉了')
  const popupTags = (src, skipDrawer) => [...src.matchAll(new RegExp(`<(asn-dialog|asn-term-close|asn-model-picker|asn-device-acct|asn-acct-incoming|asn-acct-done|asn-launch-notice)${skipDrawer ? '(?![^>]*\\slayout="stack")' : ''} v-if="([^"]+)"`, 'g'))].map(m => `${m[1]} ${m[2]}`)
  assert.ok(popupTags(html, false).includes('asn-dialog narrow.usageOpen && narrow.usageView'), '前提：不排除時掃得到底部抽屜')
  const uses = popupTags(html, true)
  assert.ok(!uses.includes('asn-dialog narrow.usageOpen && narrow.usageView'), '底部抽屜（stack）不算彈出對話框，由 m-ops-ratchet 另守')
  assert.equal(popupTags('<asn-dialog v-if="x.open" layout="split"></asn-dialog>', true).length, 1, '只排除 stack，split 對話框照樣被算進來')
  assert.deepEqual(uses, ['asn-term-close termClose.open', 'asn-model-picker modelPick.open', 'asn-device-acct deviceAcct.node', 'asn-acct-incoming accounts.state.incoming.length', 'asn-acct-done accounts.state.done.length', 'asn-launch-notice launchNotice.open', 'asn-dialog partnerDlg.open'])
  assert.match(js, /app\.component\('asn-dialog', AsnDialog\)/)
  assert.ok(html.includes('<settings-panel :title="panelTitle(k, ui.panel[k])" :st="settingsState"') && js.includes("app.component('settings-panel', SettingsPanel)"))
  assert.ok(read('pages/panel/panel.js').includes("app.component('settings-panel', SettingsPanel)"), '分離視窗用同一個元件')
})

test('守門：分離視窗不持有設定狀態或金鑰——只收快照、用 asn:set 下指令', () => {
  const panel = read('pages/panel/panel.js')
  assert.ok(panel.includes("eventHub.subscribe('asn:settings'") && panel.includes("emit('asn:set'"))
  assert.ok(!/store\(|transport|relay_|invoke\(/.test(panel.replace(/^\/\/.*$/gm, '')), '視窗裡沒有存檔、收發室或 Rust 指令的呼叫')
  const hub = jsSource('ui/pages/list/list.js')
  assert.ok(hub.includes("emit('asn:settings', settingsState.value)") && hub.includes("core.hub.on('asn:set'"))
})

test('開網址不用 explorer.exe（長網址會被當成路徑開成檔案總管），改用 ShellExecuteW', async () => {
  const fs = await import('node:fs')
  const lib = srcModule('lib.rs')
  assert.ok(!lib.includes('Command::new("explorer.exe")'), '不能再用 explorer.exe 開網址')
  assert.ok(lib.includes('ShellExecuteW('))
})

test('電腦設定第一頁（真的渲染）——登入狀態在最前面、登出鈕獨立在最下面；設備與帳號分類不再放登入狀態', async () => {
  await withCat('me', undefined, async (m) => {
    const login = await waitFor(() => m.find('.login-set'), { what: '登入狀態' })
    assert.ok(m.find('.m-card-av'), '第一頁有大頭貼卡')
    assert.ok(m.find('.settings').firstElementChild === login, '登入狀態是第一頁第一個項目')
    assertNoEl(m, '.np-set')
    const out = m.find('.m-logout')
    assert.ok(out, '登出區塊有渲染')
    assert.ok(m.find('.settings').lastElementChild === out, '登出區塊自成一塊、在最下面')
  })
  await withCat('devices', undefined, (m) => {
    assert.ok(m.find('.settings'), '設備分類有渲染')
    assert.ok(m.find('.dv-set') && m.container.textContent.includes('家用機'), '設備分類特有的內容（設備列表）在')
    assertNoEl(m, '.login-set', '設備分類不再放登入狀態')
    assertNoEl(m, '.logout-set', '設備分類不再放登出')
  })
  await withCat('accounts', undefined, (m) => {
    assert.ok(m.find('.settings'), '帳號分類有渲染')
    assert.ok(m.find('.dv-acctpage'), '帳號分類特有的區塊在')
    assertNoEl(m, '.login-set')
    assertNoEl(m, '.logout-set')
  })
  const withIds = fullState(); withIds.devices = withIds.devices.map(withIdentity)
  await withCat('devices', withIds, (m) => {
    assert.ok(m.findAll('.dv-safety [role="switch"]').some((l) => l.getAttribute('aria-label') === '允許別台設備替你的電腦切換帳號'), '切換帳號的允許選項在這台詳情的連線安全裡（#1860；#2718 換開關）')
    assertNoEl(m, '.login-set')
    assertNoEl(m, '.logout-set')
  }, { dev: 'H' })
  // 登出鈕離上面的項目有一段距離（實際算出來的 margin-top，不讀 CSS 字串）
  const css = styleCss()
  await withCat('me', undefined, (m) => {
    const style = m.document.createElement('style'); style.textContent = css; m.document.head.appendChild(style)
    try {
      const probe = m.document.createElement('div'); probe.className = 'logout-set'; m.find('.settings').appendChild(probe)
      const mt = parseInt(m.window.getComputedStyle(probe).marginTop, 10)
      assert.ok(mt >= 30 && mt < 40, `登出區塊上緣留白實際是 ${mt}px`)
    } finally { style.remove() }
  })
})

test('守門：手機設定頁——分類列表在上、使用指引在列表後；登出在「個人」內頁最下面（#1093）；帳號在名字下（個人頁）、版本在關於頁', () => {
  const html = read('pages/list/list.html')
  const a = html.indexOf('<div class="list m-meview nf-home"')
  const list = html.slice(a, html.indexOf('</div>', a))
  const part = fs.readFileSync(new URL('../../ui/parts/setting-home.mjs', import.meta.url), 'utf8')
  const listAt = part.indexOf('v-for="r in rows"'), guideAt = part.indexOf('m-guide-entry')
  assert.ok(a > 0 && list.includes('<asn-setting-home :rows="narrowSet.rows"') && listAt > 0 && guideAt > listAt, '列表 → 使用指引')
  assert.ok(!list.includes('doLogout') && !list.includes('m-logout') && !list.includes('登出'), '#1093：設定列表不再有登出鈕')
  const profile = read('lib/roster/narrow-profile.mjs')
  const panelSrc = read('lib/settings/settings-panel.mjs')
  assert.ok(profile.includes('<asn-profile-panel :av-self=') && profile.includes('<template #logout><div class="m-logout"'), '窄版個人頁把登出放進個人元件的登出插槽')
  assert.ok(panelSrc.includes(`<narrow-profile v-if="catKey === 'me' && profileApi"`), '窄版設定的個人頁用窄版個人元件')
  const comp = fs.readFileSync(new URL('../../ui/parts/profile-panel.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const stackPart = comp.slice(comp.indexOf('template: `'))
  const outAt = stackPart.indexOf(`@click="$emit('logout')">登出</asn-button>`)
  assert.ok(outAt > stackPart.indexOf('個人訊息<input') && stackPart.slice(stackPart.lastIndexOf('</div>', outAt), outAt).includes('class="m-logout"'), '登出在個人內頁的最後、自成一塊')
  assert.equal((profile.match(/<logout-panel/g) || []).length, 1, '窄版個人頁只有一處接登出（沒有直接放登出鈕）')
  assert.ok(!/logout|登出/i.test(html), '清單頁本身不放登出')
  assert.equal((comp.match(/>登出<\/asn-button>/g) || []).length, 1, '元件的手機版面只有一顆登出鈕')
  const nameAt = stackPart.indexOf('我的名字<input'), acctAt = stackPart.indexOf('{{ accountText }}')
  assert.ok(nameAt > 0 && acctAt > nameAt && stackPart.slice(nameAt, acctAt).indexOf('m-card') < 0, '帳號文字緊接在我的名字之後、同一張卡')
  const updPage = panelSrc.indexOf(`<template v-if="catKey === 'update'">`), aboutPage = panelSrc.indexOf(`<template v-if="catKey === 'about'">`)
  const updAt = panelSrc.indexOf('<asn-update-panel'), verAt = panelSrc.indexOf(':version="st.version"')
  assert.ok(updPage > 0 && updAt > updPage && aboutPage > updAt && verAt > aboutPage, '檢查更新（共用元件 AsnUpdatePanel，「檢查更新」字樣在元件裡）在「更新」頁、版本號在「關於」頁')
  assert.match(fs.readFileSync(new URL('../../ui/themes/base/mobile.css', import.meta.url), 'utf8'), /\.m-logout\{[^}]*margin-top:(2[4-9]|[3-9]\d)px/)
})

test('視窗與系統匣：「意外關閉時自動重新開啟」預設關、說明寫清楚、暫停時有人話提示與恢復鈕；不支援就不顯示（todo-next-191 B1）', async () => {
  const st = fullState()
  await withCat('window', st, (m) => assert.ok(!seen(m).includes('自動重新開啟'), '沒有 guard 狀態（舊版後端）就不顯示'))
  st.guard = { supported: true, on: false, busy: false, paused: '', blocked: '' }
  await withCat('window', st, async (m) => {
    const html = seen(m)
    assert.ok(html.includes('意外關閉時自動重新開啟'))
    assert.ok(!html.includes('只在 ASN 意外關閉時重開'), '說明收在「？」裡')
    assert.ok(!html.includes('恢復自動重開'))
    await m.trigger(m.find('.asn-help[aria-label="意外關閉時自動重新開啟說明"]'), 'click')
    assert.ok(seen(m).includes('只在 ASN 意外關閉時重開，你自己按結束不會重開。'))
    const box = m.findAll('button.asn-toggle[role=switch]').find((el) => el.getAttribute('aria-label') === '意外關閉時自動重新開啟')
    assert.equal(box.getAttribute('aria-checked'), 'false')
    await m.trigger(box, 'click')
    assert.deepEqual(m.emitted('act'), [['guard', true]])
  })
  st.guard = { ...st.guard, on: true, paused: 'ASN 最近反覆被關閉，已暫停自動重開。' }
  await withCat('window', st, async (m) => {
    const html = seen(m)
    assert.ok(html.includes('ASN 最近反覆被關閉，已暫停自動重開。') && html.includes('恢復自動重開'))
    assert.ok(!/pid|AsnGuard|schtasks|排程名/.test(m.container.innerHTML), '整份 HTML（含屬性）不出現程序代號或排程名')
    await m.trigger(m.findByText('恢復自動重開'), 'click')
    assert.deepEqual(m.emitted('act'), [['guard-resume', undefined]], '恢復鈕送出 guard-resume')
  })
  st.guard = { supported: false, on: false, busy: false, paused: '', blocked: '' }
  await withCat('window', st, (m) => assert.ok(!seen(m).includes('自動重新開啟'), '不支援的系統不顯示'))
  // 接線：預設關（以系統上的排程為準，不另存）；讀狀態、開關、恢復都走後端指令
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /const guard = reactive\(\{ supported: false, on: false, busy: false, paused: '', blocked: '' \}\)/)
  const ex = fs.readFileSync(new URL('../../ui/lib/core/tauri.mjs', import.meta.url), 'utf8')   // 指令名在出口
  for (const c of ["invoke('guard_get')", "invoke('guard_set', { on })", "invoke('guard_resume')"]) assert.ok(ex.includes(c), c)
  for (const c of ['settingsApi.guardGet()', 'settingsApi.guardSet(on)', 'settingsApi.guardResume()']) assert.ok(js.includes(c), c)
  const lib = srcModule('lib.rs')
  assert.ok(lib.includes('guard::guard_get, guard::guard_set, guard::guard_resume'))
})

test('解除安裝時刪掉自動重新開啟的排程；更新（/UPDATE 跑舊版解除安裝）時不刪（todo-next-191 B1）', () => {
  const nsh = fs.readFileSync(new URL('../../src-tauri/installer-hooks.nsh', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const m = /!macro NSIS_HOOK_PREUNINSTALL\n([\s\S]*?)!macroend/.exec(nsh)
  assert.ok(m, '要有 NSIS_HOOK_PREUNINSTALL')
  const body = m[1]
  assert.match(body, /\$\{If\} \$UpdateMode <> 1/, '更新時不刪')
  const bs = String.fromCharCode(92)   // 反斜線（NSIS 路徑），避免字串跳脫寫錯
  assert.ok(body.includes(`ExecWait '"$INSTDIR${bs}asn.exe" --guard-remove'`), '排程名交給 asn.exe 自己算')
  assert.ok(body.includes(`IfFileExists "$INSTDIR${bs}asn.exe"`) && body.includes('ClearErrors'), 'asn.exe 不在或刪不掉都不擋解除安裝')
  const main = fs.readFileSync(new URL('../../src-tauri/src/main.rs', import.meta.url), 'utf8')
  assert.ok(main.includes('asn_lib::guard::REMOVE_FLAG') && main.includes('asn_lib::guard::run_remove()'))
})
