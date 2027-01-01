import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const FRIEND = { id: 'H/財務', node: 'H', agent: '財務', nick: '財務', status: 'online', device: '家用機' }
const OPENERS = { 建立群組: f => f.openCreate(), 加入群組: f => f.openJoin(), 邀請成員: f => f.openInvite({ type: 'friend', friend: FRIEND }) }

function mountSheet(layout) {
  let flow
  const m = mountComponent(GroupSheet, Vue => {
    flow = createGroupFlow({
      api: createGroupApi(async () => ({})), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
      getFriends: () => [FRIEND], getRoom: () => undefined, logOf: () => [], reactive: Vue.reactive,
    })
    return { flow, ...(layout ? { layout } : {}) }
  })
  const body = m.document.body
  return { m, flow, find: s => m.find(s, body), findAll: s => m.findAll(s, body) }
}

for (const [name, open] of Object.entries(OPENERS)) {
  test(`#9220 手機的「${name}」是共用抽屜：有橫桿、有標題、輸入框用共用抽屜的樣式，沒有電腦小窗的關閉鈕`, async () => {
    const t = mountSheet('stack')
    try {
      open(t.flow); await t.m.nextTick()
      assert.ok(t.find('.m-ops-grip'), '上緣要有可以往下拉的橫桿')
      assert.ok(t.find('.m-ops-panel').classList.contains('gs-panel'))
      assert.ok(t.find('.m-ops-panel').classList.contains('gs-sheet'), '抽屜的留白靠這個 class')
      assert.equal(t.find('.m-ops-h').textContent, name)
      assertNoEl(t, '.dlg')
      const boxes = t.findAll('.gs-input')
      assert.ok(boxes.length, '前提：這個畫面有輸入框')
      for (const b of boxes) assert.ok(b.classList.contains('set-input') && b.classList.contains('m-ops-input'), '輸入框要用共用樣式')
    } finally { t.m.unmount() }
  })

  test(`#9220 電腦的「${name}」維持置中的小窗，輸入框用共用樣式`, async () => {
    const t = mountSheet()
    try {
      open(t.flow); await t.m.nextTick()
      assertNoEl(t, '.m-ops-grip')
      assertNoEl(t, '.m-ops-h')
      assert.ok(t.find('.dlg').classList.contains('gs-panel') && t.find('.dlg-x'))
      for (const b of t.findAll('.gs-input')) assert.ok(b.classList.contains('set-input') && !b.classList.contains('m-ops-input'))
    } finally { t.m.unmount() }
  })
}

test('#9220 點抽屜外面會關掉流程，跟系統返回鍵走同一個 close', async () => {
  const t = mountSheet('stack')
  try {
    t.flow.openJoin(); await t.m.nextTick()
    t.find('.m-ops').click(); await t.m.nextTick()
    assert.equal(t.flow.state.view, '')
    assertNoEl(t, '.gs-panel')
  } finally { t.m.unmount() }
})

test('#9220 每一個輸入框都用共用樣式，管理、備註、補卡、邀請連結那幾個也算', () => {
  const inputs = GroupSheet.template.match(/<input\b(?:[^>"]|"[^"]*")*>/g).filter(x => /class="[^"]*\bgs-input\b/.test(x))
  assert.equal(inputs.length, 11)
  for (const x of inputs) assert.ok(/ class="set-input gs-input/.test(x) && x.includes(':class="boxClass"'), x)
})
