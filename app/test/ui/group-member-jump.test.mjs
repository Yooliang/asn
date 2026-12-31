// 群組裡點成員跳一對一（#1515）：接線守門（純函式 memberFriendId 在 group-offline.test.mjs）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { styleCss } from '../helpers/ui-css.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')

test('chatpane：只有群組裡別人的訊息、有成員鍵才能點；名字與頭像有 role、aria-label、鍵盤；不在名單用輸入列下方那行說明', () => {
  const p = jsSource('ui/lib/chat/chatpane.mjs')
  assert.match(p, /openMember: \{ type: Function, default: null \}/)
  assert.match(p, /const canJump = m => !!\(isRoom\.value && props\.openMember && m && m\.k === 'them' && m\.fk\)/, '自己的訊息、一對一、沒有成員鍵都不能點')
  assert.match(p, /ok = props\.openMember\(key, props\.friend\?\.partners\?\.\[key\]\) !== false/, '#2479 點成員要把後台給的夥伴代號一起交出去（電腦、手機、分開視窗都從這裡出）')
  assert.match(p, /if \(!ok\) tell\('member_not_friend'\)/, '跳轉類的提示一律不留記錄')
  assert.equal(MESSAGES.find(r => r.key === 'member_not_friend').record, false, '跳轉類的提示一律不留記錄')
  assert.match(p, /function onSpk\(m, ev\) \{ if \(!canJump\(m\)\) return; ev\?\.stopPropagation\(\); ev\?\.preventDefault\(\); jumpMember\(m\.fk\) \}/, '不讓整則訊息的點擊（回覆選單）接著觸發')
  assert.equal((p.match(/:role="canJump\(m\) \? 'button' : null" :tabindex="canJump\(m\) \? innerTab\(m\) : null" :aria-label="canJump\(m\) \? jumpLabel\(m\) : null" @click="onSpk\(m, \$event\)" @keydown\.enter="onSpk\(m, \$event\)" @keydown\.space="onSpk\(m, \$event\)"/g) ?? []).length, 3)
  assert.match(p, /<template v-if="m\.k === 'me'">\{\{ plain\(meName\) \}\}<\/template><span class="who-name" v-else/, '自己的名字不包成可點的')
  assert.match(p, /@back="\$emit\('back'\)" @member="jumpMember"><\/action-bar>/, '電腦頂部「N 人離線」名單點的人也走同一條')
})

test('電腦：整合模式的分頁走 openChat；分離模式的對話視窗請名單視窗代開（open-chat），名單視窗再確認在名單裡', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /function openMember\(key, partnerId\) \{\n?\s*const id = memberFriendId\(key, partnerId, core\.friends\)\n?\s*if \(!id\) return false\n?\s*if \(ui\.mode === 'merged'\) narrowBack\.jump\(ui\.active, id\)\n?\s*void openChat\(id\)\n?\s*return true\n?\s*\}/)
  assert.match(js, /else if \(c\.op === 'open-chat'\) \{ if \(typeof c\.id === 'string' && core\.friends\.has\(c\.id\)\) await openChat\(c\.id\) \}/)
  assert.match(read('ui/pages/list/list.html'), /:open-member="openMember"/)
  assert.match(read('ui/pages/chat/chat.html'), /<chat-pane :open-member="openMember"/)
})

test('樣式：可點的名字、頭像只多游標與焦點框（靜止時畫面不變）', () => {
  const css = styleCss()
  assert.match(css, /\.can-jump\{cursor:pointer\}/)
  assert.doesNotMatch(css.slice(css.indexOf('#1515')), /\.can-jump\{[^}]*(color|background|text-decoration|font)/)
})
