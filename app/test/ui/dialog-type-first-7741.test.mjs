import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as groups from '../../ui/lib/rooms/groups.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { PartnerOpDialog } from '../../ui/lib/partner/partner-ops-ui.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}
const focused = m => {
  const el = m.document.activeElement
  return { label: el.getAttribute('aria-label') ?? el.closest('label')?.textContent.trim() ?? '', picked: el.selectionEnd - el.selectionStart, box: el.getAttribute('role') === 'dialog' }
}
const friend = { id: 'H/夥伴-6', node: 'H', agent: '夥伴-6', nick: '夥伴-6', status: 'online', engine: 'claude', device: '家用機' }

test('#7741 改名：一打開游標就在新名字那格，舊名字整個選起來', () => {
  const m = mountComponent(PartnerOpDialog, { friend, op: 'rename', api: {} })
  try { assert.deepEqual(focused(m), { label: '新名字', picked: '夥伴-6'.length, box: false }) } finally { m.unmount() }
})

test('#7741 沒有要填字的對話框：焦點照舊停在對話框，不會一打開就停在「關閉視窗」上', () => {
  const m = mountComponent(PartnerOpDialog, { friend, op: 'close', api: {} })
  try { assert.equal(focused(m).box, true) } finally { m.unmount() }
})

test('#7741 建立群組、加入群組：一打開就能打字；管理群組不搶到改名那格', async () => {
  const room = { id: 'g1', name: '財務小組', is_host: true, members: [{ key: '~u:me', label: '牧陽', member_kind: 'human', role: 'owner', mine: true }] }
  for (const [open, label] of [[f => f.openCreate(), '群組名稱'], [f => f.openJoin(), '邀請連結或邀請碼'], [f => f.openManage('g1'), null]]) {
    let flow
    const m = mountComponent(GroupSheet, Vue => {
      flow = createGroupFlow({
        api: groups.createGroupApi(async () => ({})), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
        getFriends: () => [friend], getRoom: id => (id === 'g1' ? room : undefined), logOf: () => [], reactive: Vue.reactive,
      })
      return { flow }
    })
    try {
      open(flow)
      await m.nextTick()
      const f = focused(m)
      assert.equal(f.box, label === null)
      if (label) assert.equal(f.label, label)
    } finally { m.unmount() }
  }
})
