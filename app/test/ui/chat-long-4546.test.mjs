import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { AsnCore, VIEW_BASE } from '../../ui/lib/core/core.mjs'
import { OLDER_PAGE } from '../../ui/lib/chat/history.mjs'
import { memStore } from '../helpers.mjs'

globalThis.Vue = { computed: fn => ({ get value() { return fn() } }), ref: v => ({ value: v }), nextTick: fn => Promise.resolve().then(fn) }
const { rowKeys } = await import('../../ui/lib/chat/follow-latest.mjs')

const read = rel => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const ID = 'W/政策'
const rows = n => Array.from({ length: n }, (_, i) => ({ k: i % 2 ? 'me' : 'them', id: `m${i}`, text: `第${i}則`, t: 1000 + i }))
const mk = n => {
  const core = new AsnCore({ transport: {}, store: memStore(), selfNode: 'T', windowName: 'T-ASN', log: () => {} })
  core.friends.set(ID, { id: ID, node: 'W', agent: '政策', nick: '政策' })
  core.logs.set(ID, rows(n))
  return core
}

test('列的鍵：有編號用編號，同樣的信重複出現也各有各的鍵，前面多出舊信時原有的信鍵不變', () => {
  const log = rows(5)
  const keys = rowKeys(log)
  assert.equal(new Set(keys).size, 5)
  const longer = rowKeys([{ k: 'them', id: 'old', text: 'x', t: 1 }, ...log])
  assert.deepEqual(longer.slice(1), keys, '前面補進舊信，後面每一列的鍵一樣（畫面不用整批重畫）')
  const twin = { k: 'them', text: '好', t: 5 }
  const dup = rowKeys([twin, { ...twin }, { ...twin }])
  assert.equal(new Set(dup).size, 3, '沒編號又完全相同的列也不能撞鍵')
})

test('畫面列表用穩定的鍵，不用位置；列表開了延後繪製', () => {
  assert.match(read('../../ui/lib/chat/chatpane/template.mjs'), /v-for="\(m, i\) in log" :key="rkeys\[i\]"/)
  assert.match(read('../../ui/themes/base/style.css'), /\.msgs>\.msg:not\(\.act-on\)\{content-visibility:auto;contain-intrinsic-size:auto \d+px\}/)
})

test('往上載入過、再回到最底或重新打開：多顯示的列數歸零，只顯示最近 VIEW_BASE 列', async () => {
  const core = mk(VIEW_BASE + 120)
  core.olderExtra.set(ID, 120)
  assert.equal(core.viewOf(ID).length, VIEW_BASE + 120)
  let logged = 0
  core.on('log', () => { logged++ })
  assert.equal(core.trimOlder(ID), true)
  assert.equal(core.viewOf(ID).length, VIEW_BASE)
  assert.equal(logged, 1)
  assert.equal(core.trimOlder(ID), false, '已經是預設範圍就不動、不通知')
  assert.equal(logged, 1)
})

test('歸零後再往上捲：先把本機已有、被收起來的列分批放回，不用重問後台', async () => {
  const core = mk(VIEW_BASE + 120)
  core.olderExtra.set(ID, 120)
  core.trimOlder(ID)
  core.olderDone.add(ID)
  const r1 = await core.loadOlder(ID)
  assert.deepEqual(r1, { more: true, added: OLDER_PAGE })
  assert.equal(core.viewOf(ID).length, VIEW_BASE + OLDER_PAGE)
  const r2 = await core.loadOlder(ID)
  assert.equal(r2.added, OLDER_PAGE)
  const r3 = await core.loadOlder(ID)
  assert.equal(r3.added, 20, '最後一批只剩 20 列')
  assert.equal(core.viewOf(ID).length, VIEW_BASE + 120)
  assert.deepEqual(await core.loadOlder(ID), { more: false, added: 0 }, '全放回來又到底了才回「沒有更多」')
})

test('畫面端：捲回最底時才要求歸零，而且只在往上載入過之後', () => {
  const src = read('../../ui/lib/chat/chatpane/pane-compose.mjs')
  assert.match(src, /if \(r\?\.added > 0\) loadedMore = true/)
  assert.match(src, /!loadedMore \|\| !f \|\| !props\.loadOlder \|\| el\.scrollHeight - el\.scrollTop - el\.clientHeight > BOTTOM_SLACK\) return\n\s+loadedMore = false\n\s+void props\.loadOlder\(f\.id, \{ trim: true \}\)/)
  assert.match(src, /follow\.noteScroll\(\)\n\s+trimAtBottom\(el\)/)
})

test('三個地方的載入函式都認「歸零」要求，打開對話時也先歸零', () => {
  assert.match(read('../../ui/pages/list/core-roster.mjs'), /opts\?\.trim \? Promise\.resolve\(\{ more: true, added: 0, trimmed: !isRoomChat\(id\) && core\.trimOlder\(id\) \}\)/)
  assert.match(read('../../ui/pages/m/use-chats.mjs'), /opts\?\.trim \? Promise\.resolve\(\{ more: true, added: 0, trimmed: !isRoomChat\(id\) && core\.trimOlder\(id\) \}\)/)
  assert.match(read('../../ui/pages/m/use-chats.mjs'), /core\.trimOlder\(id\)\n\s+pushLog\(id\)\n\s+lastChat\.value = id/)
  assert.match(read('../../ui/pages/list/chat-open.mjs'), /core\.trimOlder\(id\)\n\s+core\.markRead\(id\)/)
  assert.match(read('../../ui/pages/list/chat-open.mjs'), /core\.trimOlder\(c\.id\); pushLog\(c\.id\)/)
  assert.match(read('../../ui/pages/list/chat-open.mjs'), /\? \{ toSeq: c\.toSeq \} : c\.trim === true \? \{ trim: true \}/)
  assert.match(read('../../ui/pages/chat/chat.js'), /opts\?\.trim === true \? \{ trim: true \} : \{\}/)
})
