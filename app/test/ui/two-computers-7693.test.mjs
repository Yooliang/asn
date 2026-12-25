import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mergeHistory } from '../../ui/lib/chat/history.mjs'
import { lineRows } from '../../ui/lib/chat/line-chat.mjs'

const T = new Date(2026, 11, 25, 9, 0).getTime()
const row = (id, node, body, sec) => ({ id: `0000000${id}-0000-4000-8000-000000000000`, dir: 'me', from_node: node, body, created_at: new Date(T + sec * 1000).toISOString() })
const names = { home: 'Home-PC', office: 'Office-PC' }
const seen = (selfNode, rows) => {
  const { log } = mergeHistory([], rows, '夥伴-1', { selfNode, deviceOf: n => names[n] })
  const flags = lineRows(log, { now: T + 60_000, friendNick: '夥伴-1' })
  return log.map((m, i) => [m.text, m.from ?? '', flags[i].cont])
}

test('#7693 兩台輪流送：每換一台標頭重新開始，寫的是送那句的設備', () => {
  const rows = [row('a', 'home', '一', 0), row('b', 'office', '二', 5), row('c', 'home', '三', 10), row('d', 'home', '四', 15)]
  assert.deepEqual(seen('office', rows), [['一', 'Home-PC', false], ['二', '', false], ['三', 'Home-PC', false], ['四', 'Home-PC', true]])
  assert.deepEqual(seen('home', rows), [['一', '', false], ['二', 'Office-PC', false], ['三', '', false], ['四', '', true]])
})

test('#7693 同一台連續送的照舊併成一段', () => {
  assert.deepEqual(seen('home', [row('a', 'home', '一', 0), row('b', 'home', '二', 5)]).map(r => r[2]), [false, true])
})

test('#7693 對話單獨一個視窗：視窗回到前面時，名單那頁標已讀也補往來；群組不走這條', () => {
  const page = fs.readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8')
  const line = page.split('\n').find(l => l.includes("c.op === 'read'"))
  assert.match(line, /core\.markRead\(c\.id\);.*!isRoomChat\(c\.id\).*core\.syncHistory\(c\.id\)/)
  assert.match(fs.readFileSync(new URL('../../ui/pages/chat/chat.js', import.meta.url), 'utf8'), /addEventListener\('focus', \(\) => emit\('asn:cmd', \{ op: 'read', id \}\)\)/)
})
