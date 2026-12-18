import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const LOGIN = read('../../ui/lib/account/login-panel.mjs')
const CHAT = jsSource('ui/lib/chat/chatpane.mjs')
const VOICE = CHAT.slice(CHAT.indexOf('class="voice-install"'), CHAT.indexOf('class="reply-bar"'))

const SCOPES = { '登入面板': LOGIN }

const buttons = src => [...src.matchAll(/<asn-button([^>]*)>([\s\S]*?)<\/asn-button>/g)].map(m => ({ attrs: m[1], text: m[2], at: m.index }))
const find = (src, click, nth = -1) => {
  const hit = buttons(src).filter(b => b.attrs.includes(`@click="${click}"`))
  if (nth < 0) assert.equal(hit.length, 1, `找不到唯一的按鈕：${click}`)
  return hit[Math.max(nth, 0)]
}

test('#2105 兩處不再有舊按鈕 class、不再有裸 <button>', () => {
  for (const [name, src] of Object.entries(SCOPES)) {
    assert.ok(!src.includes('aero-btn'), `${name}還有舊 class`)
    assert.ok(!/<button[\s>]/.test(src), `${name}還有裸 <button>`)
    assert.ok(buttons(src).length >= 2, `${name}要有共用按鈕`)
  }
})

test('#2105 元件都有註冊共用元件（否則共用按鈕畫不出來）', () => {
  assert.equal((LOGIN.match(/components: \{ \.\.\.UI_KIT \}/g) || []).length, 2, '登入與登出兩個面板')
  assert.match(CHAT, /components: \{ \.\.\.UI_KIT,/)
})

test('#2105 成對的確認：取消在左、確定在右，確定是主要鈕，放在動作列裡', () => {
  const pairs = []
  for (const [name, src, no, yes] of pairs) {
    const n = find(src, no), y = find(src, yes)
    assert.ok(n.at < y.at, `${name}：取消要在確定左邊`)
    assert.match(n.text, /^取消$/, `${name}：取消字樣`)
    assert.ok(!/level="primary"/.test(n.attrs), `${name}：取消不是主要鈕`)
    assert.match(y.attrs, /level="primary"/, `${name}：確定是主要鈕`)
    const between = src.slice(n.at, y.at)
    assert.ok(!between.includes('</asn-actions>'), `${name}：兩顆在同一個動作列`)
    assert.ok(src.lastIndexOf('<asn-actions>', n.at) > src.lastIndexOf('</asn-actions>', n.at), `${name}：取消在動作列裡`)
  }
  const c = find(LOGIN, 'cancel', 1), a = find(LOGIN, 'logout(false)'), b = find(LOGIN, 'logout(true)')
  assert.ok(c.at < a.at && a.at < b.at, '登出確認：取消、只登出、登出並結束')
  assert.ok(LOGIN.lastIndexOf('<asn-actions>', c.at) > LOGIN.lastIndexOf('</asn-actions>', c.at), '登出確認在動作列裡')
})

test('#4366 語音辨識下載：說明加取消加下載走共用確認框，下載中換共用狀態行，外層只留版位', () => {
  assert.ok(VOICE.length > 100, '有取到語音辨識下載那一區')
  assert.match(VOICE, /<asn-confirm v-if="!voice\.state\.install\.busy" text="[^"]+" yes="下載" @yes="voice\.installStt\(\)" @no="voice\.dismissInstall\(\)"><\/asn-confirm>/)
  assert.match(VOICE, /<asn-status v-else kind="busy" :text="voice\.state\.install\.text"><\/asn-status>/)
  assert.ok(!/<asn-button|<button|role="alert"/.test(VOICE), '不自己畫按鈕，也不自己掛警示角色')
})

test('#4366 語音辨識下載中：現代與 line 皮膚疊在聊天內容上，進度那行要有自己的底色與框，不能只剩字壓在對話上', () => {
  for (const [skin, path] of [['modern', '../../ui/themes/modern/modern.css'], ['line', '../../ui/themes/line/line.css']]) {
    const css = read(path)
    const rule = css.split('\n').find(l => l.includes(`[data-skin="${skin}"] .compose-main > .voice-install > .asn-status{`) && l.includes('background:'))
    assert.ok(rule, `${skin}：進度那行要有底色`)
    assert.match(rule, /border:1px solid/, `${skin}：進度那行要有框`)
    assert.match(rule, /border-radius:/, `${skin}：進度那行要有圓角`)
  }
})

test('#2105 登出、撤銷、結束是危險鈕；取消與一般動作不是', () => {
  for (const click of ['ask', 'logout(false)', 'logout(true)']) assert.match(find(LOGIN, click).attrs, /state="danger"/, `登出類：${click}`)
  for (const [src, click, nth] of [[LOGIN, 'cancel', 0], [LOGIN, 'cancel', 1]]) {
    assert.ok(!/state="danger"/.test(find(src, click, nth).attrs), `${click} 不該是危險鈕`)
  }
  assert.equal(find(LOGIN, 'ask').text, '登出')
})

test('#2105 舊按鈕規則已清：.settings／.av-btns 底下的 aero-btn 與 logout-btn 不得再出現在三套樣式', () => {
  for (const f of ['themes/base/style.css', 'parts/style-shell.css', 'parts/style-chat-media.css', 'parts/style-settings.css', 'themes/line/line.css', 'themes/modern/modern.css']) {
    const css = fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
    assert.doesNotMatch(css, /\.settings \.aero-btn|\.av-btns \.aero-btn|\.logout-btn/, `${f} 還有已沒人用的舊按鈕規則`)
  }
})
