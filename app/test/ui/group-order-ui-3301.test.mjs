import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { groupOrderRows, moveGroupOrder } from '../../ui/lib/roster/dims.mjs'
import { AsnLookPanel, lookItems } from '../../ui/parts/look-panel.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#3301 組的先後列照分組依給固定組，已存順序套上去，上下移只換相鄰兩組', () => {
  assert.deepEqual(groupOrderRows('status', []).map(r => r.key), ['unread', 'status:busy', 'status:active', 'status:idle', 'status:offline', '__archived'])
  assert.deepEqual(groupOrderRows('status', ['status:offline', 'status:active']).map(r => r.key), ['unread', 'status:offline', 'status:active', 'status:busy', 'status:idle', '__archived'])
  assert.deepEqual(groupOrderRows('engine', []).map(r => r.label), ['未讀', 'Claude', 'Gemini', 'Grok', 'Codex', 'DeepSeek', 'MiniMax', 'Muse', '其他', '已封存'])
  assert.deepEqual(groupOrderRows('device', ['device:x']).map(r => r.key), ['unread', 'device:*', '__archived'])
  assert.deepEqual(moveGroupOrder('status', [], 'status:active', -1), ['unread', 'status:active', 'status:busy', 'status:idle', 'status:offline', '__archived'])
  assert.deepEqual(moveGroupOrder('status', [], 'unread', -1), ['unread', 'status:busy', 'status:active', 'status:idle', 'status:offline', '__archived'])
  assert.deepEqual(moveGroupOrder('status', [], '__archived', 1), ['unread', 'status:busy', 'status:active', 'status:idle', 'status:offline', '__archived'])
})

test('#3301 切換分組依按上下不洗掉另一維度與不在固定清單的組', () => {
  const saved = ['status:offline', 'status:active', 'engine:claude', 'engine:aegis']
  const moved = moveGroupOrder('engine', saved, 'engine:gemini', -1)
  assert.deepEqual(moved.filter(k => k.startsWith('status:')), ['status:offline', 'status:active'])
  assert.ok(moved.includes('engine:aegis'), '不在固定清單的廠商組還在')
  assert.deepEqual(moved.filter(k => ['engine:gemini', 'engine:claude'].includes(k)), ['engine:gemini', 'engine:claude'])
  assert.deepEqual(moveGroupOrder('status', moved, 'status:active', -1).filter(k => k.startsWith('engine:')), moved.filter(k => k.startsWith('engine:')))
})

test('#3301 外觀頁名單區有組的先後上下鈕，按了送出新順序，兩端變灰', async () => {
  const m = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, true), skin: 'aero', layout: 'split', values: { skin: 'aero', frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color', tabDim: 'device', groupDim: 'status', groupOrder: [] } })
  try {
    const rows = m.findAll('.asn-look-order-row')
    assert.deepEqual(rows.map(r => r.querySelector('span').textContent), ['未讀', '忙碌', '活躍', '閒置', '離線', '已封存'])
    const btns = rows.flatMap(r => [...r.querySelectorAll('button')])
    assert.equal(btns[0].disabled, true)
    assert.equal(btns.at(-1).disabled, true)
    await m.trigger(m.find('[aria-label="活躍往上移"]'), 'click')
    assert.deepEqual(m.emitted('pick').at(-1)[0], { key: 'groupOrder', value: ['unread', 'status:active', 'status:busy', 'status:idle', 'status:offline', '__archived'] })
  } finally { m.unmount() }
})

test('#3301 分組依設備時組的先後只排各設備這一整塊，設備之間照設備順序', () => {
  const m = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, true), skin: 'aero', layout: 'split', values: { skin: 'aero', frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color', tabDim: 'status', groupDim: 'device', groupOrder: [] } })
  try {
    assert.deepEqual(m.findAll('.asn-look-order-row').map(r => r.querySelector('span').textContent), ['未讀', '各設備', '已封存'])
    assert.match(m.find('.asn-look-order .asn-note').textContent, /設備順序/)
  } finally { m.unmount() }
})

test('#3301 設定接線：狀態快照帶 groupOrder，指令寫回 dims，操作清單有登記', () => {
  assert.match(read('../../ui/pages/list/list.js'), /groupOrder: dims\.groupOrder/)
  assert.match(read('../../ui/pages/list/list.js'), /case 'groupDim': case 'groupOrder': case 'sortBy': Object\.assign\(dims, rosterPick\(dims, op, value, \{ skin: skin\.value \}\)\); break/)
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /'groupOrder'/)
})
