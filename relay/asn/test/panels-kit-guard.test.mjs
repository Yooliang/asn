// 守門（#2105 搬頁面：登入面板、雲端邀請面板、語音辨識下載）：
// 這三處一律用共用按鈕——不再出現舊 class、不再有裸 <button>；取消在左、確定在右（主要鈕）；登出／撤銷／結束是危險鈕。
// 規範見 docs/畫面規範.md 第二、四節。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import { jsSource } from './helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const LOGIN = read('../ui/lib/login-panel.mjs')
// #1763 C6：雲端邀請面板的畫面搬進共用元件 parts/cloud-panel.mjs（電腦 split、手機 stack 兩份樣板）；lib/cloud-invite.mjs 只剩邏輯與註冊
const CLOUD_LOGIC = read('../ui/lib/cloud-invite.mjs')
const CLOUD_PANEL = read('../ui/parts/cloud-panel.mjs')
const STACK_AT = CLOUD_PANEL.indexOf('<div v-else class="m-card m-form m-cloud')
const CLOUD = CLOUD_PANEL.slice(0, STACK_AT)        // 電腦（split）樣板：原本這支測試掃的那一份
const CLOUD_STACK = CLOUD_PANEL.slice(STACK_AT)     // 手機（stack）樣板：同樣的規矩一併守
const CHAT = jsSource('ui/lib/chatpane.mjs')
// 聊天窗只管語音辨識下載那一區（其餘按鈕不在這一張範圍）
const VOICE = CHAT.slice(CHAT.indexOf('class="voice-install"'), CHAT.indexOf('class="reply-bar"'))

const SCOPES = { '登入面板': LOGIN, '雲端邀請面板（電腦）': CLOUD, '雲端邀請面板（手機）': CLOUD_STACK, '語音辨識下載': VOICE }

/** 取出所有共用按鈕：{ text, attrs, at } */
const buttons = src => [...src.matchAll(/<asn-button([^>]*)>([\s\S]*?)<\/asn-button>/g)].map(m => ({ attrs: m[1], text: m[2], at: m.index }))
const find = (src, click, nth = -1) => {
  const hit = buttons(src).filter(b => b.attrs.includes(`@click="${click}"`))
  if (nth < 0) assert.equal(hit.length, 1, `找不到唯一的按鈕：${click}`)
  return hit[Math.max(nth, 0)]
}

test('#2105 三處不再有舊按鈕 class、不再有裸 <button>', () => {
  assert.ok(VOICE.length > 100, '有取到語音辨識下載那一區')
  for (const [name, src] of Object.entries(SCOPES)) {
    assert.ok(!src.includes('aero-btn'), `${name}還有舊 class`)
    assert.ok(!/<button[\s>]/.test(src), `${name}還有裸 <button>`)
    assert.ok(buttons(src).length >= 2, `${name}要有共用按鈕`)
  }
})

test('#2105 三個元件都有註冊共用元件（否則共用按鈕畫不出來）', () => {
  assert.equal((LOGIN.match(/components: \{ \.\.\.UI_KIT \}/g) || []).length, 2, '登入與登出兩個面板')
  assert.match(CLOUD_PANEL, /components: \{ AsnButton, AsnActions \}/, '共用元件自己註冊按鈕與動作列')
  assert.match(CLOUD_LOGIC, /components: \{ AsnCloudPanel \}/, '雲端邀請面板註冊共用元件')
  assert.match(CHAT, /components: \{ \.\.\.UI_KIT,/)
})

test('#2105 成對的確認：取消在左、確定在右，確定是主要鈕，放在動作列裡', () => {
  const pairs = []
  for (const [side, src] of [['電腦', CLOUD], ['手機', CLOUD_STACK]]) {
    pairs.push([`雲端邀請（${side}）：建立`, src, "$emit('cancel-form')", "$emit('create')"], [`雲端邀請（${side}）：核准`, src, "$emit('cancel-approve')", "$emit('approve')"], [`雲端邀請（${side}）：改名儲存`, src, "$emit('cancel-rename')", "$emit('rename')"])
  }
  pairs.push(['語音辨識下載', VOICE, 'voice.dismissInstall()', 'voice.installStt()'])
  for (const [name, src, no, yes] of pairs) {
    const n = find(src, no), y = find(src, yes)
    assert.ok(n.at < y.at, `${name}：取消要在確定左邊`)
    assert.match(n.text, /^(取消|\{\{ text\.cancel \}\})$/, `${name}：取消字樣（手機的字取自 CLOUD_TEXT.cancel＝取消）`)
    assert.ok(!/level="primary"/.test(n.attrs), `${name}：取消不是主要鈕`)
    assert.match(y.attrs, /level="primary"/, `${name}：確定是主要鈕`)
    const between = src.slice(n.at, y.at)
    assert.ok(!between.includes('</asn-actions>'), `${name}：兩顆在同一個動作列`)
    assert.ok(src.lastIndexOf('<asn-actions>', n.at) > src.lastIndexOf('</asn-actions>', n.at), `${name}：取消在動作列裡`)
  }
  // 登出確認：取消在最左，後面才是兩種登出
  const c = find(LOGIN, 'cancel', 1), a = find(LOGIN, 'logout(false)'), b = find(LOGIN, 'logout(true)')
  assert.ok(c.at < a.at && a.at < b.at, '登出確認：取消、只登出、登出並結束')
  assert.ok(LOGIN.lastIndexOf('<asn-actions>', c.at) > LOGIN.lastIndexOf('</asn-actions>', c.at), '登出確認在動作列裡')
})

test('#2105 登出、撤銷、結束是危險鈕；取消與一般動作不是', () => {
  for (const click of ['ask', 'logout(false)', 'logout(true)']) assert.match(find(LOGIN, click).attrs, /state="danger"/, `登出類：${click}`)
  for (const src of [CLOUD, CLOUD_STACK]) assert.match(find(src, "$emit('revoke', r.id)").attrs, /state="danger"/, '撤銷')
  for (const [src, click, nth] of [[LOGIN, 'cancel', 0], [LOGIN, 'cancel', 1], [CLOUD, "$emit('open-rename', r.id)"], [CLOUD, "$emit('create')"], [CLOUD_STACK, "$emit('open-rename', r.id)"], [CLOUD_STACK, "$emit('create')"], [VOICE, 'voice.dismissInstall()']]) {
    assert.ok(!/state="danger"/.test(find(src, click, nth).attrs), `${click} 不該是危險鈕`)
  }
  // 文字沒被改
  assert.equal(find(CLOUD, "$emit('revoke', r.id)").text, "{{ st.confirmId === r.id ? '確認撤銷' : '撤銷' }}")
  assert.equal(find(CLOUD_STACK, "$emit('revoke', r.id)").text, '{{ st.confirmId === r.id ? text.revokeSure : text.revoke }}')
  assert.equal(find(LOGIN, 'ask').text, '登出')
})

// 設定頁與內嵌面板都搬完了：這幾條舊按鈕的規則不得回來（#2105 清理）
test('#2105 舊按鈕規則已清：.settings／.av-btns 底下的 aero-btn 與 logout-btn 不得再出現在三套樣式', () => {
  for (const f of ['style.css', 'parts/style-shell.css', 'parts/style-chat-media.css', 'parts/style-settings.css', 'line.css', 'modern.css']) {
    const css = fs.readFileSync(new URL(`../ui/${f}`, import.meta.url), 'utf8')
    assert.doesNotMatch(css, /\.settings \.aero-btn|\.av-btns \.aero-btn|\.logout-btn/, `${f} 還有已沒人用的舊按鈕規則`)
  }
})
