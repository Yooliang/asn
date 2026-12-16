import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { INVITE_HELD_TEXT } from '../../ui/lib/rooms/invite-hold.mjs'

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#4291 第 18 項：手機登入頁收到群組邀請時顯示暫存提示，字只用共用的一句、不顯示邀請碼', () => {
  const html = read('pages/login/login.html'), js = read('pages/login/login.js')
  assert.match(html, /<p class="login-note" v-if="inviteHeld" role="status">\{\{ INVITE_HELD_TEXT \}\}<\/p>/, '登入頁要有邀請暫存提示')
  assert.ok(js.includes("import { INVITE_HELD_TEXT, createInviteHold } from '../../lib/rooms/invite-hold.mjs'"), '提示句與暫存走共用出口')
  assert.ok(!js.includes(INVITE_HELD_TEXT) && !html.includes(INVITE_HELD_TEXT), '不另寫一份提示句')
  assert.match(js, /createInviteHold\(\{ reactive, isMain: \(\) => false,/, '登入頁一律先暫存，不開加入框')
  assert.match(js, /if \(isPhone\) \{\n\s+const inviteHub = createWindowHub\(\)\n\s+watchInvite\(inviteHub, inviteHold\.receive\)\n\s+void mobileStateApi\.invitePeek\(\)\.then\(inviteHold\.receive\)/, '手機收即時邀請，也只讀查詢啟動前收到的那一份')
  assert.ok(!/invitePending\(\)\.then/.test(js), '登入頁不取走外殼暫存，留給名單開框')
  assert.match(js, /inviteHeld = computed\(\(\) => inviteHold\.st\.held\)/)
  assert.match(js, /return \{ INVITE_HELD_TEXT, inviteHeld,/)
  assert.doesNotMatch(html, /\{\{[^}]*code[^}]*\}\}/i, '畫面不顯示邀請碼')
})
