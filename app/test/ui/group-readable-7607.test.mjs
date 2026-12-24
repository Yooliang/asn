import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as groups from '../../ui/lib/rooms/groups.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { mountComponent } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

test('#7607 成員與設定：名字用表情符號開頭時，頭像是第一個字，不是半個表情符號', () => {
  const members = [
    { key: 'x:1', label: '牧陽', member_kind: 'human', role: 'owner', mine: true },
    { key: 'x:2', label: '🌸阿美', member_kind: 'human', role: 'member' },
    { key: 'N~a', label: '🐱小明', member_kind: 'ai', mine: true, partner_id: 'p_00000000000000000001' },
  ]
  const flow = createGroupFlow({
    api: groups.createGroupApi(async () => ({ ok: true })), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
    getFriends: () => [{ id: 'N/b', partnerId: 'p_00000000000000000002', node: 'N', agent: 'b', nick: '🎯報表', label: '🎯報表', device: '辦公室', status: 'online' }],
    getRoom: () => ({ id: 'g1', name: '🎉年終聚餐', is_host: true, members }), logOf: () => [],
  })
  flow.openManage('g1')
  assert.equal(flow.state.addable.length, 1, '有一個可以帶進來的夥伴')
  const m = mountComponent(GroupSheet, { flow })
  try {
    assert.deepEqual(m.findAll('.gs-members .gs-av', m.document.body).map(e => e.textContent), ['牧', '阿', '小', '報'])
  } finally { m.unmount() }
})

test('#7607 手機的群組頭像字：表情符號開頭的群組名取整個字', () => {
  assert.equal(roomPseudoFriend({ chatId: 'room:g1', name: '🎉年終聚餐', count: 3 }).dp, '🎉')
  assert.equal(roomPseudoFriend({ chatId: 'room:g1', name: '財務小組', count: 3 }).dp, '財')
})

const line = fs.readFileSync(new URL('../../ui/themes/line/line.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const root = name => line.match(new RegExp(`--${name}:(#[0-9a-f]{6})`))[1]
const lum = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
const colorOf = sel => [...line.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(m => m[1].split(',').some(s => s.trim() === `:root[data-skin="line"] ${sel}`)).map(m => m[2].match(/(?:^|;)color:([^;]+)/)?.[1]).filter(Boolean).at(-1)

test('#7607 LINE 外觀手機版的淡藍底：抬頭的狀態、人數、讀不到的說明與「重試」對比都到 4.5', () => {
  const head = '.m-chat .m-plate-head'
  for (const sel of [`${head} .m-plate-sub`, `${head} .m-plate.is-offline .m-plate-sub`, `${head} .m-plate-count`, '.msgs .asn-status.k-unreadable', '.msgs .asn-status-retry']) {
    const name = colorOf(sel)?.match(/^var\(--([\w-]+)\)$/)?.[1]
    assert.ok(name, `${sel} 要用變數指定字色`)
    const r = ratio(root(name), root('line-bg'))
    assert.ok(r >= 4.5, `${sel} 對比 ${r.toFixed(2)}，不到 4.5`)
  }
})
