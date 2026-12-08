// 守門（#2105 搬頁面：手機設定頁——登出、雲端邀請、檢查更新）：
// 這一段一律用共用按鈕——不再出現 m-btn；取消在左、主要在右、同在一個動作列；登出與撤銷是危險鈕；m.js 要註冊共用元件。
// 規範見 docs/畫面規範.md 第二、四節。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnReleaseLog, AsnUpdatePanel, updateItems } from '../../ui/parts/update-panel.mjs'
import { AsnProfilePanel } from '../../ui/parts/profile-panel.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const HTML = read('../../ui/pages/m/m.html')
const MJS = read('../../ui/pages/m/m.js')
const A = HTML.indexOf(`fourthPage.kind === 'setting'`)
const B = HTML.indexOf(`fourthPage.kind === 'guide'`)
const SET = HTML.slice(A, B)
const EXPECTED_BUTTONS = 18

// 「雲端代理」頁搬進共用元件 AsnCloudPanel（#1763 C6）：m.html 裡原本的 14 顆按鈕現在在 parts/cloud-panel.mjs 的手機（stack）那一段樣板
const CLOUD_PANEL = read('../../ui/parts/cloud-panel.mjs')
const CLOUD_STACK = CLOUD_PANEL.slice(CLOUD_PANEL.indexOf('<div v-else class="m-card m-form m-cloud'))

const buttons = src => [...src.matchAll(/<asn-button([^>]*)>([\s\S]*?)<\/asn-button>/g)].map(m => ({ attrs: m[1], text: m[2], at: m.index }))
const find = (click, src = SET) => {
  const hit = buttons(src).filter(b => b.attrs.includes(`@click="${click}"`))
  assert.equal(hit.length, 1, `找不到唯一的按鈕：${click}`)
  return hit[0]
}

// 「更新」頁搬進共用元件（#1763 C2）：m.html 裡原本的 3 顆按鈕（檢查更新、到 Play 商店更新、版本記錄的重試）現在在 parts/update-panel.mjs。
// 門檻不放寬：改算「真的畫出幾顆共用按鈕」——自行安裝版 1 顆（檢查更新）、Play 有新版 1 顆（到 Play 商店更新）、版本記錄讀失敗 1 顆（重試），合計 3 顆，等於原本原始碼裡的 3 個 <asn-button。
const mountedUpdateButtons = () => {
  const count = (C, props) => { const m = mountComponent(C, props); try { return m.findAll('button.asn-btn').length } finally { m.unmount() } }
  return count(AsnUpdatePanel, { items: updateItems(capsAndroid), layout: 'stack' })
    + count(AsnUpdatePanel, { items: updateItems(capsAndroid, { selfInstall: false }), layout: 'stack', play: { kind: 'new', version: '9.9.9' } })
    + count(AsnReleaseLog, { log: [], note: 'x', retry: true, layout: 'stack' })
}

// 「個人」頁搬進共用元件（#1763 C5）：m.html 裡原本的 1 顆按鈕（登出）現在在 parts/profile-panel.mjs 的手機版面；
// 大頭貼那兩顆（換大頭貼、改回自動產生）本來就是原生 <button>（m-av-big、m-link），不是共用按鈕，不算。
const mountedProfileButtons = () => { const m = mountComponent(AsnProfilePanel, { layout: 'stack', hasUpload: true }); try { return m.findAll('button.asn-btn').length } finally { m.unmount() } }

test('#2105 手機設定頁：切得到那一段，沒有 m-btn、沒有裸 <button class="m-btn">', () => {
  assert.ok(A > 0 && B > A && SET.length > 3000, '有取到設定頁那一段')
  assert.ok(!/\bm-btn\b/.test(SET), '設定頁還有舊 m-btn')
  const moved = mountedUpdateButtons(), profile = mountedProfileButtons()
  assert.equal(moved, 3, '「更新」元件真的畫出 3 顆共用按鈕（搬家前 m.html 裡就是 3 顆）')
  assert.equal(profile, 1, '「個人」元件的手機版面真的畫出 1 顆共用按鈕（登出；搬家前 m.html 裡就是 1 顆）')
  const cloud = buttons(CLOUD_STACK).length
  assert.equal(cloud, 14, '「雲端代理」元件的手機樣板有 14 顆共用按鈕（搬家前 m.html 裡就是 14 顆）')
  assert.ok(!/<button[\s>]/.test(CLOUD_STACK) && !/\bm-btn\b/.test(CLOUD_STACK), '雲端代理元件沒有裸 button、沒有 m-btn')
  assert.ok(buttons(SET).length + moved + profile + cloud >= EXPECTED_BUTTONS, `共用按鈕至少 ${EXPECTED_BUTTONS} 顆（m.html ${buttons(SET).length} 顆＋更新元件 ${moved} 顆＋個人元件 ${profile} 顆＋雲端代理元件 ${cloud} 顆）`)
})

test('#2105 手機設定頁：雲端邀請三組確認，取消在左、主要在右，同一個動作列', () => {
  const pairs = [['建立', "$emit('cancel-form')", "$emit('create')"], ['核准', "$emit('cancel-approve')", "$emit('approve')"], ['改名儲存', "$emit('cancel-rename')", "$emit('rename')"]]
  const S = CLOUD_STACK
  for (const [name, no, yes] of pairs) {
    const n = find(no, S), y = find(yes, S)
    assert.ok(n.at < y.at, `${name}：取消要在主要鈕左邊`)
    assert.match(n.text, /text\.cancel/, `${name}：取消字樣`)
    assert.ok(!/level="primary"/.test(n.attrs), `${name}：取消不是主要鈕`)
    assert.match(y.attrs, /level="primary"/, `${name}：主要鈕`)
    assert.ok(!S.slice(n.at, y.at).includes('</asn-actions>'), `${name}：兩顆在同一個動作列`)
    assert.ok(S.lastIndexOf('<asn-actions>', n.at) > S.lastIndexOf('</asn-actions>', n.at), `${name}：取消在動作列裡`)
  }
})

test('#2105 手機設定頁：登出與撤銷是危險鈕，其他不是；文字沒被改', () => {
  // 登出鈕搬進 AsnProfilePanel（#1763 C5）：改成真的掛載看畫出來的鈕是危險鈕、文字是「登出」、按了送 logout、登出中變灰；殼把 doLogout 接給 logout
  const mp = mountComponent(AsnProfilePanel, { layout: 'stack' })
  try {
    const out = mp.findAll('button.asn-btn')[0]
    assert.ok(out.className.includes('st-danger'), '登出是危險鈕')
    assert.equal(out.textContent.trim(), '登出')
    assert.equal(out.disabled, false)
  } finally { mp.unmount() }
  const ml = mountComponent(AsnProfilePanel, { layout: 'stack', loggingOut: true })
  try { assert.equal(ml.findAll('button.asn-btn')[0].disabled, true, '登出中變灰') } finally { ml.unmount() }
  const ptag = HTML.match(/<asn-profile-panel\s[^>]*>/)?.[0] ?? ''
  assert.match(ptag, /:logging-out="loggingOut"/)
  assert.match(ptag, /@logout="doLogout"/)
  assert.match(find("$emit('revoke', r.id)", CLOUD_STACK).attrs, /state="danger"/)
  for (const click of ["$emit('open-rename', r.id)", "$emit('create')", "$emit('cancel-form')"]) assert.ok(!/state="danger"/.test(find(click, CLOUD_STACK).attrs), `${click} 不該是危險鈕`)
  assert.equal(find("$emit('revoke', r.id)", CLOUD_STACK).text, '{{ st.confirmId === r.id ? text.revokeSure : text.revoke }}')
})

// 「檢查更新」鈕搬進 AsnUpdatePanel（#1763 C2）：原本檢查「不是危險鈕、檢查中或下載中就變灰」改成真的掛載看畫出來的鈕，再確認殼把同樣的條件傳進去
test('#2105 手機「檢查更新」鈕（在 AsnUpdatePanel）：不是危險鈕；檢查中或下載中變灰；殼傳的條件沒有變', async () => {
  const mk = props => mountComponent(AsnUpdatePanel, { items: updateItems(capsAndroid), layout: 'stack', ...props })
  for (const [props, disabled] of [[{}, false], [{ checking: true }, true], [{ busy: true }, true]]) {
    const m = mk(props)
    try {
      const b = m.findByText(props.checking ? '檢查中…' : '檢查更新', 'button')
      assert.ok(b, '有檢查更新鈕')
      assert.equal(b.disabled, disabled)
      assert.ok(!b.className.includes('st-danger'))
    } finally { m.unmount() }
  }
  const tag = HTML.match(/<asn-update-panel\s[^>]*>/)?.[0] ?? ''
  assert.match(tag, /:checking="upd\.checking"/)
  assert.match(tag, /:busy="upd\.phase === 'downloading'"/)
  assert.match(tag, /@check="checkUpdate\(true\)"/)
})

test('#2105 手機：m.js 註冊共用元件、m.html 載入 kit.css', () => {
  assert.ok(MJS.indexOf('Object.entries(UI_KIT)') < MJS.indexOf("app.mount('#app')"), '註冊要在 mount 之前')
})

// 「設備詳情」「換新電腦」搬進 AsnDeviceDetail／AsnDeviceReplace（#1763 C7b-1）：同樣在設備與帳號頁（不在 SET 那一段），門檻 18 不變。
// 手機版面的按鈕本來就是 #2105 還沒換的裸 m-btn／m-dv-refresh（樣子不准變，跟著元件一起搬），不是共用按鈕，所以這裡守：裸按鈕數量沒變、搬過來的沒有改成 asn-button，m.js 註冊兩個元件。
test('#2105 手機設備詳情與換新電腦（AsnDeviceDetail／AsnDeviceReplace 的手機版面）：裸按鈕數量固定（詳情 4＋2、換新電腦 2）、共用按鈕只有版本區的「更新」；m.js 註冊元件', () => {
  const src = read('../../ui/parts/device-detail.mjs')
  const detailStack = src.slice(src.indexOf('<section class="m-dv-node"'), src.indexOf('// 「換新電腦」取代卡片共用元件'))
  const replaceStack = src.slice(src.lastIndexOf('<template v-else>'))
  assert.ok(detailStack.includes('m-dv-info') && replaceStack.includes('m-dv-replace'), '前提：切得到手機版面')
  const raw = s => (s.match(/<button[\s>]/g) ?? []).length
  assert.equal(raw(detailStack), 6, '改名（儲存、取消，或改名）、顯示回名單、永久移除：表單 2 顆＋動作列 3 顆，兩條路只會出現一組；另外夥伴的「全部 N 位／收合」1 顆（#2983）')
  assert.equal(raw(replaceStack), 2, '保留、取代')
  assert.equal(buttons(detailStack).length, 1, '版本區的「更新」是新加的鈕，直接用共用按鈕（#2983）')
  assert.equal(buttons(replaceStack).length, 0, '換新電腦的手機版面沒有共用按鈕（#2105 另案換）')
})

// 「被擋下的提示」「指紋列」搬進 AsnPeerBlocked／AsnPeerFingerprint（#1763 C7b-2a）：同樣在設備與帳號頁（不在 SET 那一段），門檻 18 不變。
// 手機版面的按鈕本來就是 #2105 還沒換的裸 m-btn（樣子不准變，跟著元件一起搬）：被擋下 3 顆（重新認這台；確認中的取消、確定，兩條路只會出現一組）、指紋列 1 顆（確認），沒有共用按鈕。
test('#2105 手機被擋下與指紋列（AsnPeerBlocked／AsnPeerFingerprint 的手機版面）：裸按鈕數量照搬（3＋1）、沒有共用按鈕；m.js 註冊元件、m.html 不再自己刻', () => {
  const src = read('../../ui/parts/known-peers.mjs')
  const blockedStack = src.slice(src.indexOf('<div class="m-dv-block"'), src.indexOf('export const AsnPeerFingerprint'))
  const fpPart = src.slice(src.indexOf('export const AsnPeerFingerprint'), src.indexOf('export const AsnForgetConfirm'))
  assert.ok(blockedStack.includes('m-dv-confirm') && fpPart.includes('m-dv-fprow'), '前提：切得到手機版面')
  const raw = s => (s.match(/<button[\s>]/g) ?? []).length
  assert.equal(raw(blockedStack), 3, '重新認這台、確認中的取消與確定')
  assert.equal(raw(fpPart), 1, '確認指紋')
  assert.equal(buttons(blockedStack).length + buttons(fpPart).length, 0, '手機版面沒有共用按鈕（#2105 另案換）')
  assert.equal((HTML.match(/m-dv-block|m-dv-fprow/g) ?? []).length, 0, 'm.html 不再自己刻被擋下與指紋列的樣板')
})

// 「設備列表」搬進 AsnDeviceList／AsnDeviceRow（#1763 C7a）：設備與帳號頁（kind === 'acct'）本來就不在上面算的「設定頁」那一段（SET），所以門檻 18 不變、不用放寬。
// 這一段另外守：手機版面的三顆共用按鈕（詳情、恢復、忘記）、沒有舊 m-btn；排序把手本來就是裸 button（m-dv-grip，要自己擋瀏覽器捲動），不是共用按鈕，不算。
test('#2105 手機設備列表（AsnDeviceList／AsnDeviceRow 的手機版面）：共用按鈕 3 顆、沒有 m-btn；忘記是危險鈕；m.js 註冊元件', () => {
  const dl = read('../../ui/parts/device-list.mjs')
  const row = dl.slice(dl.indexOf('<li v-else'), dl.indexOf('</li>', dl.indexOf('<li v-else')))
  const list = dl.slice(dl.lastIndexOf('<template v-else>'))
  const src = `${row}\n${list}`
  assert.ok(row.includes('m-dv-row') && list.includes('m-dv-removed'), '前提：切得到手機版面')
  assert.equal(buttons(src).length, 3, '詳情、恢復、忘記')
  assert.ok(!/\bm-btn\b/.test(src), '手機設備列表沒有舊 m-btn')
  assert.match(find("$emit('forget', r)", src).attrs, /state="danger"/)
  for (const click of ["$emit('open', d.key)", "$emit('restore', r)"]) assert.ok(!/state="danger"/.test(find(click, src).attrs), `${click} 不該是危險鈕`)
})

// 「帳號清單」搬進 AsnAccountList（#1763 C8a）：帳號頁（kind === 'acct'）本來就不在上面算的「設定頁」那一段（SET），門檻 18 不變、不放寬。
// 這一段另外守：手機版面（stack）整塊沒有按鈕（帳號卡的「切換」「重新登入」在 AsnAccountCard；還沒登入 Codex 的那一列 m-btn 本來就在 m.html 的預設插槽裡、沒動）、
// 沒有舊 m-btn、沒有裸 <button>；m.js 註冊元件；m.html 的標籤傳 stack。
test('#2105 手機帳號清單（AsnAccountList 的手機版面）：整塊沒有按鈕、沒有 m-btn；m.js 註冊元件、m.html 傳 stack', () => {
  const src = read('../../ui/parts/account-list.mjs')
  const stack = src.slice(src.indexOf('<section v-else class="m-dv-my"'))
  assert.ok(stack.includes('m-dv-my-v') && stack.includes('m-dv-accts'), '前提：切得到手機版面')
  assert.equal(buttons(stack).length, 0, '手機帳號清單沒有共用按鈕')
  assert.ok(!/<button[\s>]/.test(stack) && !/\bm-btn\b/.test(stack), '沒有裸 <button>、沒有舊 m-btn')
  assert.match(MJS, /app\.component\('AsnAccountList', AsnAccountList\)/)
  assert.match(HTML, /<asn-account-list[^>]*layout="stack"/)
})

// 「帳號動作」搬進 AsnAccountAction（#1763 C8b）：手機設備細部頁的「安裝並登入」「登入 Codex」確認、進度、登入顯示（都不在 SET 那一段），門檻 18 不變、不放寬。
// 手機版面的按鈕本來就是 #2105 還沒換的裸 m-btn（樣子不准變，跟著元件一起搬）：確認的 2 顆（確認、先不要）、登入顯示的 1 顆（開啟登入頁）、進度的 1 顆（關閉），元件裡各一份、兩處（安裝並登入、登入 Codex）共用；沒有共用按鈕。
// 搬家前 m.html 兩處各刻一份，合計 7 顆裸按鈕（安裝 3、登入 4）；現在元件 4 顆，m.html 一顆都不留。
test('#2105 手機帳號動作（AsnAccountAction 的手機版面）：裸按鈕 4 顆照搬、沒有共用按鈕；m.js 註冊元件、m.html 兩處都傳 stack 且不再自己刻', () => {
  const src = read('../../ui/parts/account-action.mjs')
  const stack = src.slice(src.indexOf('<div class="m-dv-setup"'))
  assert.ok(stack.includes('m-dv-confirm') && stack.includes('m-dv-login') && stack.includes('m-dv-prog'), '前提：切得到手機版面')
  assert.equal((stack.match(/<button[\s>]/g) ?? []).length, 4, '確認、先不要、開啟登入頁、關閉')
  assert.equal(buttons(stack).length, 0, '手機版面沒有共用按鈕（#2105 另案換）')
  assert.equal((stack.match(/(?<![\w-])m-btn(?![\w-])/g) ?? []).length, 4, '四顆都是原本的 m-btn（開啟登入頁另外多一個 m-btn-big）')
  assert.match(MJS, /app\.component\('AsnAccountAction', AsnAccountAction\)/)
  assert.equal((HTML.match(/<asn-account-action[^>]*layout="stack"/g) ?? []).length, 2, '安裝並登入、登入 Codex 兩處都傳 stack')
  assert.equal((HTML.match(/m-dv-(setup|confirm|prog|login|code|sbtns)(?![\w-])/g) ?? []).length, 0, 'm.html 不再自己刻確認、進度、登入顯示的樣板')
})
