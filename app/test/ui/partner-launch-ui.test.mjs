import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { MODEL_CATALOG } from '../../ui/lib/launch/model-catalog.mjs'
import { CONSOLE_QUERY_TIMEOUT_MS, withTimeout, launchDeviceRows, launchDisableReason, remoteModelRows, foregroundOnlyProfile } from '../../ui/lib/partner/partner-launch-ui.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { localLaunchRequest } from '../../ui/lib/launch/auto-run.mjs'

test('設備選單：本機排第一', () => {
  const rows = launchDeviceRows(
    [{ node: 'W', device: '工作機' }, { node: 'H', device: '家用' }],
    { selfNode: 'H', nodeOrder: ['W', 'H'] },
  )
  assert.deepEqual(rows.map(r => r.key), ['H', 'W'])
})

test('無法開啟時有繁中原因', () => {
  assert.match(launchDisableReason('H', { selfNode: 'H', partnerModels: [{ installed: false }], remoteLaunchers: {} }), /尚未偵測/)
  assert.match(launchDisableReason('W', { selfNode: 'H', partnerModels: [], remoteLaunchers: {} }), /尚未回報/)
  assert.equal(launchDisableReason('H', { selfNode: 'H', partnerModels: [{ installed: true }], remoteLaunchers: {} }), '')
})

test('#4973 名單右鍵與開新夥伴框沒有前台／背景', () => {
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  const menu = html.slice(html.indexOf('class="av-menu buddy-menu"'), html.indexOf('class="av-menu launch-picker"'))
  const openChat = menu.split('\n').find(l => l.includes('開啟對話'))
  assert.ok(openChat && !/v-if/.test(openChat), '「開啟對話」是固定項目，不能掛 v-if')
  assert.doesNotMatch(html, /buddy-why-console|toggleBuddyConsole|partner-display|顯示方式|前台|背景運行/)
  const request = localLaunchRequest({ run: 'term', profile: 'claude' }, { name: 'a', cwd: 'x' })
  assert.equal('display' in request, false, '開新夥伴不再送顯示方式')
})

test('查詢逾時或失敗都回 null，不卡住', async () => {
  const t0 = Date.now()
  assert.equal(await withTimeout(new Promise(() => {}), 80), null)
  assert.ok(Date.now() - t0 < 1000)
  assert.equal(await withTimeout(Promise.reject(new Error('x')), 500), null)
  assert.deepEqual(await withTimeout(Promise.resolve({ ok: 1 }), 500), { ok: 1 })
  assert.ok(CONSOLE_QUERY_TIMEOUT_MS <= 2000)
})

test('別台設備的模型列：用它回報的 profile 與標籤，不看本機偵測；沒有回報就是空的', () => {
  const rows = remoteModelRows({ profiles: [{ id: 'claude', label: 'Claude（互動視窗）' }, { id: 'default', label: '一般（含 Chrome）' }, { id: '', label: 'x' }, null], cwd_allow: ['D:\a'], max_per_hour: 6 })
  assert.deepEqual(rows.map(r => [r.profileId, r.label, r.installed]), [['claude', 'Claude（互動視窗）', true], ['default', '一般（含 Chrome）', true]])
  assert.equal(rows[0].id, 'claude', '認得的 profile 沿用圖示代號')
  assert.equal(rows[1].modeLabel, '開在 ASN 終端')
  assert.deepEqual(remoteModelRows(null), [])
  assert.deepEqual(remoteModelRows({ profiles: 'x' }), [])
  assert.equal(remoteModelRows({ profiles: [{ id: 'gemini' }] })[0].label, 'Gemini', '沒給標籤用目錄上的名字')
})

test('開新夥伴對話框：模型列依設備切換（本機偵測／別台回報），並在開啟時重抓別台的設定', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /remoteModelRows\(remoteLaunchers\.value\[partnerDlg\.node\]\)/)
  assert.match(js, /void refreshLaunchers\(\)\.then\(/)
})

test('pi 是互動式：第一句話交給啟動端，說明不提前台', () => {
  assert.equal(foregroundOnlyProfile('pi'), true)
  for (const id of ['claude', 'codex', 'gemini', 'grok']) assert.equal(foregroundOnlyProfile(id), false, id)
  const pi = MODEL_CATALOG.find(m => m.profileId === 'pi')
  assert.equal(pi.mode, 'window', 'pi 的 mode 保持 window')
  assert.doesNotMatch(pi.modeLabel, /尚在擴充|手動|前台/)
})

test('開新夥伴對話框：第一句話交給啟動端', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /foregroundOnlyProfile\(partnerDlg\.profile\)/)
  assert.match(js, /localLaunchRequest\(dlgAuto\.value, \{ name: partnerDlg\.name, cwd: partnerDlg\.cwd, firstMessage: partnerDlg\.firstMessage, foregroundOnly,/, '送出內容由 localLaunchRequest 組')
})

test('別台回報的清單：目錄外的背景設定用回報的模式；Grok、pi 沿用目錄', () => {
  const rows = remoteModelRows({ profiles: [{ id: 'grok', label: 'Grok（背景運行、內建通道）', engine: 'acp', mode: 'background' }, { id: 'pi', label: 'pi（互動視窗）', engine: 'pi', mode: 'window' }, { id: 'mybg', label: '自訂', mode: 'background' }, { id: 'mywin', label: '舊版' }], cwd_allow: ['x'] })
  assert.deepEqual(rows.map(r => [r.profileId, r.mode]), [['grok', 'background'], ['pi', 'window'], ['mybg', 'background'], ['mywin', 'window']])
  assert.equal(rows[2].modeLabel, '用 acp通道，沒有畫面')
  assert.equal(foregroundOnlyProfile('pi'), true)
})

test('開新夥伴是三頁精靈（#351）：「＋」只留「新增夥伴…」，按下直接進第 1 頁選設備', () => {
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  const js = jsSource('ui/pages/list/list.js')
  const picker = html.slice(html.indexOf('class="av-menu launch-picker"'), html.indexOf('</ul>', html.indexOf('class="av-menu launch-picker"')))
  assert.ok(picker.includes('@click="openPartnerDlg()"'), '「＋」的「新增夥伴…」直接打開精靈')
  assert.ok(!picker.includes('launchDeviceRows'), '「＋」選單不再列設備')
  const dlg = html.slice(html.indexOf('class="partner-dlg" title="開新夥伴"'), html.indexOf('class="partner-actions"', html.indexOf('class="partner-dlg" title="開新夥伴"')))
  assert.ok(dlg.includes('<asn-launch-stage :form-step="partnerDlg.step"') && dlg.includes(':progress="partnerDlg.progress"'), '步驟條與小機器人跟手機用同一支元件（#2739）')
  for (const s of ['廠牌與運行', '名稱與路徑', 'partner-steps']) assert.ok(!dlg.includes(s), `舊的步驟名「${s}」不該還在（#2354、#2739）`)
  const at = step => dlg.indexOf(`v-show="!partnerDlg.progress &amp;&amp; partnerDlg.step === ${step}"`)
  assert.ok(at(1) > 0 && at(2) > at(1) && at(3) > at(2), '三頁表單在送出後都收起')
  const step1 = dlg.slice(at(1), at(2))
  assert.ok(step1.includes('v-for="d in launchDeviceRows"') && step1.includes('pickPartnerDevice(d.key)'), '第 1 頁列設備')
  assert.ok(step1.includes(':disabled="!!launchDisableReason(d.key)"'), '不能開的設備反灰')
  assert.ok(dlg.slice(at(2)).includes('dlgVendors'), '第 2 頁是模型（加型號）')
  assert.ok(dlg.slice(at(3)).includes('partnerDlg.cwd'), '第 3 頁是名字、資料夾、第一句話')
  assert.match(js, /function openPartnerDlg\(nodeKey = ''\) \{[\s\S]*?partnerDlg\.step = 1[\s\S]*?pickPartnerDevice\(pre\)/, '帶設備進來也從第 1 頁開始、預先選好')
  assert.match(js, /function pickPartnerDevice\(nodeKey\) \{\s*if \(launchDisableReasonFor\(nodeKey\) \|\| nodeKey === partnerDlg\.node\) return/, '不能開的設備選不起來；再點同一台不洗掉後面已選的')
  assert.ok(step1.includes('@keydown="partnerDevKey"') && /function partnerDevKey\(e\)[\s\S]*?filter\(k => !launchDisableReasonFor\(k\)\)/.test(js), '設備清單能用方向鍵選，跳過不能開的')
  assert.ok(!js.includes('function pickLaunchDevice('), '舊的「選單先選設備」入口已拿掉')
})

test('開新夥伴精靈的小修（#378 截圖）：沒選到設備時不顯示空的設備段、截圖不硬切頁（#2354：運行與摘要列都拿掉了）', () => {
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  const js = jsSource('ui/pages/list/list.js')
  const node = html.split('\n').find(l => l.includes('class="partner-node"') && l.includes('partnerDlg.deviceLabel'))
  assert.ok(node && node.includes('partnerDlg.node &amp;&amp;') && node.includes('&amp;&amp; partnerDlg.deviceLabel"'), '「設備：」要有選到設備且有名稱才顯示')
  assert.match(js, /partnerDlg\.deviceLabel = deviceNameOf\(nodeKey, \{ nodeNames: nodeNames\.value, friends: friends\.value \}\) \|\| nodeKey/, '裝置名稱是空字串也退回節點代號')
  assert.match(js, /if \(partnerDlg\.node\) for \(const n of \[2, 3\]\)/, '截圖沒選到設備就不切到第 2、3 頁')
})

test('開新夥伴的設備清單不列「永久移除」的設備（跟設定頁、設備頁籤一致）；本機不會被濾掉', () => {
  const friends = [
    { node: 'H', device: '家用機', status: 'online' },
    { node: 'VM', device: 'VM測試機', status: 'offline' },
    { node: 'OP', device: 'Oppo 手機', status: 'offline' },
    { node: 'W', device: '工作機', status: 'online' },
  ]
  const keys = opt => launchDeviceRows(friends, { selfNode: 'W', ...opt }).map(r => r.key)
  assert.deepEqual(keys({}), ['W', 'H', 'VM', 'OP'])
  assert.deepEqual(keys({ removed: ['VM', 'OP'] }), ['W', 'H'])
  assert.deepEqual(keys({ removed: ['W', 'VM'] }), ['W', 'H', 'OP'], '本機寫進移除清單也照樣列出')
  assert.deepEqual(keys({ removed: [] }), ['W', 'H', 'VM', 'OP'], '還原後（清單拿掉）就回來')
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /launchDeviceRows\(friends\.value, \{[^}]*removed: devPrefs\.deviceRemoved/, '電腦版帶上設定裡的移除清單')
})

test('開新夥伴送出：名字或資料夾沒填、這個廠牌現在不能開，都在送出之前就擋下，不會把請求送出去（手機與電腦同一份）', () => {
  const src = jsSource('ui/pages/list/ads-terms.mjs')
  const start = src.indexOf('export async function submitPartnerDlg()')
  assert.ok(start >= 0, '找不到 submitPartnerDlg')
  const body = src.slice(start)
  const emptyGate = body.search(/if \(!partnerDlg\.name\.trim\(\) \|\| !partnerDlg\.cwd\) \{[^}]*; return \}/)
  const runGate = body.search(/if \(!partnerCanRun\.value\) \{[^}]*; return \}/)
  const localSend = body.indexOf('launchSetupApi.partnerLaunchLocal(request)')
  const remoteSend = body.indexOf('launchApi.launch(body)')
  assert.ok(emptyGate > 0, '沒填名字或資料夾要擋下並結束')
  assert.ok(runGate > 0, '廠牌現在不能開要擋下並結束')
  assert.ok(localSend > 0 && remoteSend > 0, '找不到本機與別台的送出')
  assert.ok(emptyGate < localSend && emptyGate < remoteSend, '沒填名字或資料夾的檢查在兩種送出之前')
  assert.ok(runGate < localSend && runGate < remoteSend, '廠牌能不能開的檢查在兩種送出之前')
})
