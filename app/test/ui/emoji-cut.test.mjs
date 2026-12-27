import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { cutText } from '../../ui/lib/core/value.mjs'
import { initial } from '../../ui/lib/chat/text.mjs'
import { lastWords, LAST_WORDS_MAX } from '../../ui/lib/mobile/mobile.mjs'
import { cleanRow } from '../../ui/lib/chat/history.mjs'
import { emptyRowView } from '../../ui/lib/rooms/collab.mjs'

globalThis.Vue ??= createRequire(import.meta.url)('../../ui/vendor/vue.global.prod.js')
const { GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')
const rooms = await import('../../ui/lib/mobile/mobile-rooms.mjs')
const whole = s => assert.ok(s.isWellFormed(), JSON.stringify(s))

test('#7600 剪短文字：剪到表情符號中間就整個不要，其他照原本的長度', () => {
  assert.equal(cutText('好的👍', 3), '好的')
  assert.equal(cutText('好的👍', 4), '好的👍')
  assert.equal(cutText('一二三四', 3), '一二三')
  assert.equal(cutText(null, 3), '')
})

test('#7600 名單上最後一句話、從哪台裝置寄的：最後一個字是表情也不會變成亂碼', () => {
  whole(lastWords([{ k: 'them', text: '字'.repeat(LAST_WORDS_MAX - 1) + '👍👍' }]))
  const row = cleanRow({ id: '00000000-0000-4000-8000-000000000001', dir: 'them', body: 'a', created_at: '2026-12-25T00:00:00Z', from_node_name: '機'.repeat(39) + '🏠' })
  whole(row.fromName)
})

test('#7600 群組名和成員名用表情開頭：頭像不會變成亂碼', () => {
  const row = { chatId: 'room:1', name: '🎉慶功群', count: 3 }
  const friend = Object.values(rooms).filter(f => typeof f === 'function').map(f => { try { return f(row) } catch { return null } }).find(f => f?.dp !== undefined)
  assert.equal(friend.dp, '🎉')
  assert.equal(initial('🌸鳳梨酥'), '鳳')
  assert.equal(initial('🐱'), '🐱')
  assert.equal(initial('…'), '?')
  assert.equal(emptyRowView({ name: '🌸小美' }).initial, '小')
  assert.doesNotMatch(GroupSheet.template, /label\.slice\(0, 1\)/)
  assert.equal(GroupSheet.template.match(/\{\{ initial\([ma]\.label\) \}\}/g).length, 3)
})
