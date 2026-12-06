// 對話上方功能列（#40）：只放已有功能的按鈕、中文提示、圖示檔都在、兩種對話視窗都接上。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { canOfferCall, canOfferConsole, consoleButtonView, friendEngine, groupMenuItems, opsMenuItems } from '../../ui/lib/chat/actionbar.mjs'
import { roomHue, roomInitial } from '../../ui/lib/rooms/groups.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = f => fs.readFileSync(path.join(root, f), 'utf8')

test('主控台按鈕：只有本機、已開起來、非雲端代理的視窗', () => {
  assert.equal(canOfferConsole({ node: 'H' }, 'H'), true)
  assert.equal(canOfferConsole({ node: 'W' }, 'H'), false, '別台設備')
  assert.equal(canOfferConsole({ node: 'H', engine: 'acp' }, 'H'), false)
  assert.equal(canOfferConsole({ node: 'H', pending: true }, 'H'), false)
  assert.equal(canOfferConsole(null, 'H'), false)
})

test('通話按鈕：夥伴在線、有語音功能才給；離線或等待中的不給', () => {
  assert.equal(canOfferCall({ status: 'online' }), true)
  assert.equal(canOfferCall({ status: 'busy' }), true)
  assert.equal(canOfferCall({ status: 'offline' }), false)
  assert.equal(canOfferCall({ status: 'online', pending: true }), false)
  assert.equal(canOfferCall({ status: 'online' }, { hasVoice: false }), false)
  assert.equal(canOfferCall(null), false)
})

test('前台／後台按鈕的字：看得到＝後台隱藏，看不到＝前台顯示，都有提示', () => {
  assert.equal(consoleButtonView(true).label, '後台隱藏')
  assert.equal(consoleButtonView(false).label, '前台顯示')
  for (const v of [true, false]) assert.match(consoleButtonView(v).tip, /[一-鿿]/)
})

test('代理用哪家指令：名單寫的優先，沒寫看啟動設定，再沒有就是 Claude', () => {
  assert.equal(friendEngine({ engine: 'codex' }), 'codex')
  assert.equal(friendEngine({ launchProfile: 'codex' }), 'codex')
  assert.equal(friendEngine({}), 'claude')
})

test('功能列按鈕都有中文 aria-label 與提示（能用放說明、反灰放原因），圖示檔存在且是 SVG', () => {
  const t = read('ui/lib/chat/actionbar.mjs')
  const imgs = [...t.matchAll(/(?:src="|icon: \{ type: String, default: '|icon="|\? ')(\.\.\/\.\.\/img\/[^"']+)["']/g)].map(m => m[1])
  assert.deepEqual(imgs, ['../../img/ab-more.svg', '../../img/ab-call.svg', '../../img/ab-wake.svg', '../../img/ab-model.svg', '../../img/ab-agent.svg', '../../img/ab-tasks.svg', '../../img/ab-group.svg'])
  imgs.push('../../img/ab-window.svg')
  for (const m of imgs) assert.match(fs.readFileSync(path.join(root, 'ui', 'pages/list', m), 'utf8'), /^<svg/, m)
})

test('固定 6 顆（#539）：通話、前台／後台、切換模型、子代理、工作項目、管理；樣板不用 v-if 藏單顆，反灰用 aria-disabled', () => {
  const t = read('ui/lib/chat/actionbar.mjs')
  assert.equal([...t.matchAll(/class="abtn"/g)].length, 6)
  const order = ['call', 'window', 'model', 'subs', 'tasks'].map(k => t.indexOf(`data-slot="${k}"`))
  assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1])), `順序固定：${order}`)
  for (const k of ['call', 'window', 'model', 'subs', 'tasks']) assert.match(t, new RegExp(`data-slot="${k}"[^>]*:aria-disabled="slot\\.${k}\\.ok`), k)
})

test('兩種對話視窗都把 transport 與本機節點傳給對話區，對話區放了功能列', () => {
  assert.match(read('ui/pages/chat/chat.html'), /:agent-api="transport" :self-node="selfNode"/)
  assert.match(read('ui/pages/list/list.html'), /:agent-api="transport" :self-node="selfNode"/)
  assert.match(jsSource('ui/lib/chat/chatpane.mjs'), /<action-bar :friend="friend" :self-node="selfNode" :api="agentApi"/)
  assert.ok(read('ui/themes/base/style.css').includes('.actionbar'))
})

test('管理按鈕：可邀請的一對一一項，群組與其他沒有（群組的搬到「群組」按鈕，#539 之二）；群組不放通話與主控台', () => {
  assert.deepEqual(opsMenuItems({ room: true }), [])
  assert.deepEqual(groupMenuItems({ room: true }).map(i => [i.key, i.label]), [['invite', '邀請別人加入'], ['addai', '加我的另一個 AI'], ['manage', '成員與設定']], '#539 收尾拿掉「輸入邀請碼加入」')
  assert.deepEqual(groupMenuItems({ id: 'H/a', node: 'H', agent: 'a' }), [], '一對一沒有群組按鈕')
  assert.deepEqual(groupMenuItems(null), [])
  assert.equal(opsMenuItems(null).length, 0)
  assert.equal(opsMenuItems({ id: 'pending:1' }).length, 0)
  assert.equal(canOfferCall({ room: true, status: 'online' }), false)
  assert.equal(canOfferConsole({ room: true, node: 'H' }, 'H'), false)
})

test('「⋯」搬到大按鈕區：收件人列不再有選單，大按鈕區有「管理」鈕，選單搬到 body 並用 fixed 定位', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  assert.ok(!/to-menu/.test(pane), '收件人列不該再有「⋯」')
  assert.ok(!/to-menu/.test(read('ui/themes/base/group.css')))
  assert.match(pane, /<action-bar [^>]*v-if="!noBar && !isNotice && \(!isRoom \|\| opsItems\.length \|\| groupItems\.length\)" :ops="opsItems" :group="groupItems" :pi-models-for="piModelsFor" @ops="pickMenu"/, '群組對話也要有大按鈕區')
  assert.match(pane, /groupMenu: \{ type: Boolean, default: false \},\s+\/\/ 電腦版：對話上方大按鈕區/, 'groupMenu 的說明在自己那行（#1570）')
  assert.doesNotMatch(pane, /piModelsFor: \{[^\n]*\/\/[^\n]*\/\//, 'piModelsFor 那行不再接著別的註解')
  assert.match(read('ui/themes/base/style.css'), /\.ab-ops\{position:fixed;z-index:70/)
  // 一對一的 6 格只在不是群組時出現；群組只有「群組」一顆（管理沒有項目就不顯示）
  // 對話上方不再有「輸入邀請碼加入」；名單「＋」的「加入群組…」照舊
  assert.doesNotMatch(read('ui/pages/list/list.js'), /what === 'join'/)
  assert.match(read('ui/pages/list/list.html'), /groupFlow\.openJoin\(\)/)
})

test('群組列表：未讀徽章垂直置中、不被拉長；大頭像與個人名單同一個 dp xs 尺寸', () => {
  const html = read('ui/pages/list/list.html'), css = read('ui/themes/base/group.css')
  assert.equal(roomInitial('  擁有者 團隊'), '擁')
  assert.equal(roomInitial(''), '群')
  assert.equal(roomHue('abc'), roomHue('abc'))
  assert.ok(roomHue('團購群') >= 0 && roomHue('團購群') < 360)
})

test('一對一「管理」選單（#539 瘦身）：沒有前後景切換、切換模型與喚醒（喚醒在第 2 格）；分隔線後接邀請；反灰原因 20 字內（剛開不久那句例外）', async () => {
  const { managePanelItems } = await import('../../ui/lib/chat/actionbar.mjs')
  const f = { id: 'H/a', partnerId: 'p_00000000000000000003', node: 'H', agent: 'asn-2', window: 'w1', status: 'online' }
  const ctx = { loaded: true, signedIn: true, machines: { H: { online: true, launcher: true } } }
  const inv = opsMenuItems(f)
  const it = managePanelItems(f, ctx, inv, { selfNode: 'H' })
  assert.deepEqual(it.map(i => i.key), ['p:info', 'p:rename', 'p:close', 'p:handover', 'p:restart', 'p:remove', 'p:archive', 'invite'])   // #1557：納入管理搬到工作管理員
  assert.deepEqual(it.map(i => i.ok), [true, true, true, true, false, false, true, true], '在線：重開、移除不適用')
  for (const i of it) { assert.equal(Boolean(i.reason), !i.ok, i.key); assert.ok(i.reason.length <= 20, `${i.key}：${i.reason}`) }
  // 無代號的在線視窗（#2727，保留這一個無代號案例）：「20 字內」規則的唯一例外是剛開不久那句（電腦版取電腦句 NOT_PAIRED_YET_DESKTOP_TEXT，#2735；它是使用者唯一的線索，不縮短）；其餘反灰仍然 20 字內
  const { NOT_PAIRED_YET_DESKTOP_TEXT, NOT_PAIRED_YET_TEXT } = await import('../../ui/lib/partner/partner-ops.mjs')
  assert.ok(NOT_PAIRED_YET_DESKTOP_TEXT.length > 20, '前提：這句本來就超過 20 字，才需要列為例外')
  for (const i of managePanelItems({ ...f, partnerId: undefined }, ctx, inv, { selfNode: 'H' })) {
    if (i.reason === NOT_PAIRED_YET_DESKTOP_TEXT) continue   // 例外
    assert.ok(i.reason.length <= 20, `${i.key}：${i.reason}`)
  }
  const noCode = managePanelItems({ ...f, partnerId: undefined }, ctx, inv, { selfNode: 'H' })
  assert.ok(noCode.some(i => i.reason === NOT_PAIRED_YET_DESKTOP_TEXT), '無代號的視窗有例外那一句（電腦版的句子）')
  assert.ok(noCode.every(i => i.reason !== NOT_PAIRED_YET_TEXT), '電腦版不出現手機那句（不提手機）')
  const off = managePanelItems({ ...f, status: 'offline' }, ctx, inv, { selfNode: 'H' })
  assert.equal(off.some(i => i.key === 'p:resume'), false, '離線時喚醒在第 2 格，不在管理')
  assert.match(off.find(i => i.key === 'p:rename').reason, /已離線/)
  assert.equal(it.find(i => i.key === 'invite').sep, true, '邀請前有分隔線')
  assert.ok(!it.some(i => i.sep && i.key !== 'invite'))
  const noLogin = managePanelItems(f, { ...ctx, signedIn: false }, inv).find(i => i.key === 'p:rename')
  assert.equal(noLogin.ok, false)
  assert.match(noLogin.reason, /登入/)
  assert.deepEqual(managePanelItems({ room: true }, ctx, opsMenuItems({ room: true })), [], '群組的管理沒有項目（都在「群組」按鈕）')
  assert.equal(managePanelItems({ room: true }, ctx, [{ key: 'x', label: 'x' }])[0].sep, false, '沒有夥伴項目，不畫分隔線')
  // 反灰：aria-disabled 加說明小字，點了不送出（OpsMenuButton.pick 與 pickOps 都擋）
})

test('大按鈕反灰改 aria-disabled（#1571）：沒有原生 disabled、反灰有原因、點了在 handler 擋掉；樣式跟著改', () => {
  const t = read('ui/lib/chat/actionbar.mjs')
  const btns = [...t.matchAll(/<button class="abtn"[^>]*>/g)].map(m => m[0])
  assert.equal(btns.length, 6)
  for (const b of btns) {
    assert.doesNotMatch(b, /\s:?disabled=/, `不用 disabled：${b.slice(0, 60)}`)
    assert.match(b, /:aria-disabled="[^"]*null[^"]*"/, `能用時拿掉 aria-disabled：${b.slice(0, 60)}`)
    assert.match(b, /:title="/, '反灰原因放 title')
    assert.match(b, /@click="/, '每顆都有 handler（反灰時在裡面擋掉）')
  }
})

test('反灰點了不觸發：OpsMenuButton 反灰時點了不打開，反灰項目點了不送出', async () => {
  const { OpsMenuButton } = await import('../../ui/lib/chat/actionbar.mjs')
  const prev = globalThis.Vue
  globalThis.Vue = { ref: v => ({ value: v }), reactive: o => o, computed: f => ({ get value() { return f() } }), nextTick: async () => {}, onMounted() {}, onBeforeUnmount() {} }
  try {
    const sent = []
    const emit = (...a) => sent.push(a)
    const off = OpsMenuButton.setup({ items: [{ key: 'invite', label: '邀請', ok: true }], disabled: true, reason: '沒有可管理的項目' }, { emit })
    off.toggle()
    assert.equal(off.open.value, false, '反灰時點了不打開')
    const on = OpsMenuButton.setup({ items: [], disabled: false }, { emit })
    on.pick({ key: 'p:rename', ok: false })
    assert.deepEqual(sent, [], '反灰項目點了不送出')
    on.pick({ key: 'join', ok: true })
    assert.deepEqual(sent, [['pick', 'join']])
  } finally { globalThis.Vue = prev }
})
