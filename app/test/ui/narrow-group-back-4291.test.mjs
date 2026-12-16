import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { reactive, rig, settle } from '../helpers/narrow-sheet-rig.mjs'

const { bindNarrowGroupBack } = await import('../../ui/pages/list/narrow-claim-back.mjs')
const { afterSheetRecord } = await import('../../ui/lib/mobile/sheet-back.mjs')
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const CODE = 'AbCdEf0123456789_-xyz'

function groupRig({ column = 'list', narrow = true } = {}) {
  const t = rig({ column, narrow })
  if (column === 'chat') t.back.enter()
  const opened = []
  const respond = {
    group_create: { id: 'g9', name: '財務小組' },
    group_invite_preview: { kind: 'room', inviter_name: '牧陽', room_name: '財務小組' },
    group_invite_accept: { room_id: 'g7', name: '財務小組', kind: 'room' },
  }
  const invoke = async (cmd, args) => {
    assert.equal(cmd, 'relay_group')
    return respond[args.action] ?? {}
  }
  const flow = createGroupFlow({
    api: createGroupApi(invoke), copy: async () => {},
    openRoom: rid => afterSheetRecord(t.nav, 'group', () => { opened.push(rid); t.back.enter() }),
    refreshRooms: async () => {}, getFriends: () => [], getRoom: () => null, logOf: () => [], reactive,
  })
  bindNarrowGroupBack({ flow, sheetNav: t.sheetNav })
  return { ...t, flow, opened }
}

test('#4291 追加項窄版建立／加入群組框：開框推一筆記錄，返回鍵只關框、人還在名單', async () => {
  for (const [view, open] of [['create', f => f.openCreate()], ['join', f => f.openJoin()]]) {
    const t = groupRig()
    try {
      const base = t.depth()
      open(t.flow)
      await settle()
      assert.deepEqual([t.flow.state.view, t.nav.sheet, t.depth(), t.records('group')], [view, 'group', base + 1, 1], view + '：開框多一筆記錄')
      t.press()
      await settle()
      assert.deepEqual([t.flow.state.view, t.nav.sheet, t.depth(), t.pending(), t.env.column], ['', '', base, 0, 'list'], view + '：返回鍵只關框、沒有多退')
    } finally { t.end() }
  }
})

test('#4291 追加項窄版建立／加入群組框：按取消關框時退掉那一筆記錄，不留殘記錄', async () => {
  for (const open of [f => f.openCreate(), f => f.openJoin()]) {
    const t = groupRig()
    try {
      const base = t.depth()
      open(t.flow)
      await settle()
      assert.equal(t.depth(), base + 1)
      t.flow.close()
      await settle()
      assert.equal(t.pending(), 1, '關框叫了退一筆')
      t.flush()
      await settle()
      assert.deepEqual([t.flow.state.view, t.nav.sheet, t.depth(), t.records('group'), t.env.column], ['', '', base, 0, 'list'])
    } finally { t.end() }
  }
})

test('#4291 追加項窄版建立群組送出成功：先退框那一筆記錄、再進聊天室，返回鍵回名單只退一層', async () => {
  const t = groupRig()
  try {
    const base = t.depth()
    t.flow.openCreate()
    await settle()
    t.flow.state.name = '財務小組'
    await t.flow.submitCreate()
    await settle()
    assert.deepEqual([t.flow.state.view, t.opened, t.pending()], ['', [], 1], '框已關、記錄還沒退完，先不進聊天室')
    t.flush()
    await settle()
    assert.deepEqual([t.opened, t.nav.sheet, t.depth(), t.records('group'), t.env.column], [['g9'], '', base + 1, 0, 'chat'], '記錄退完才進聊天室，只多對話那一筆')
    t.press()
    await settle()
    assert.deepEqual([t.depth(), t.env.column], [base, 'list'], '返回鍵回名單')
  } finally { t.end() }
})

test('#4291 追加項窄版加入群組送出成功：先退框那一筆記錄、再進聊天室，返回鍵回名單只退一層', async () => {
  const t = groupRig()
  try {
    const base = t.depth()
    t.flow.openJoin()
    await settle()
    t.flow.state.input = CODE
    await t.flow.lookup()
    assert.equal(t.flow.state.step, 'preview')
    await t.flow.acceptInvite()
    await settle()
    assert.deepEqual([t.flow.state.view, t.opened, t.pending()], ['', [], 1], '框已關、記錄還沒退完，先不進聊天室')
    t.flush()
    await settle()
    assert.deepEqual([t.opened, t.nav.sheet, t.depth(), t.records('group'), t.env.column], [['g7'], '', base + 1, 0, 'chat'], '記錄退完才進聊天室，只多對話那一筆')
    t.press()
    await settle()
    assert.deepEqual([t.depth(), t.env.column], [base, 'list'], '返回鍵回名單')
  } finally { t.end() }
})

test('#4291 追加項窄版在對話裡建立群組送出成功：退框那一筆後進新群組，返回鍵回名單', async () => {
  const t = groupRig({ column: 'chat' })
  try {
    const base = t.depth()
    t.flow.openCreate()
    await settle()
    assert.deepEqual([t.nav.sheet, t.depth()], ['group', base + 1])
    t.flow.state.name = '財務小組'
    await t.flow.submitCreate()
    await settle()
    assert.deepEqual([t.opened, t.pending()], [[], 1])
    t.flush()
    await settle()
    assert.deepEqual([t.opened, t.nav.sheet, t.depth(), t.records('group'), t.env.column], [['g9'], '', base, 0, 'chat'], '回到對話那一筆，不疊新記錄')
    t.press()
    await settle()
    assert.equal(t.env.column, 'list', '返回鍵回名單')
  } finally { t.end() }
})

test('#4291 追加項寬版建立群組：不推記錄，送出成功直接進聊天室', async () => {
  const t = groupRig({ narrow: false })
  try {
    const base = t.depth()
    t.flow.openCreate()
    await settle()
    assert.deepEqual([t.flow.state.view, t.nav.sheet, t.depth()], ['create', '', base])
    t.flow.state.name = '財務小組'
    await t.flow.submitCreate()
    await settle()
    assert.deepEqual([t.opened, t.pending(), t.depth(), t.env.column], [['g9'], 0, base, 'chat'])
  } finally { t.end() }
})

test('#4291 追加項清單頁真的接上：群組四個框用窄版返回記錄，開聊天室等框那一筆退完', () => {
  const js = read('../../ui/pages/list/list.js')
  assert.match(js, /bindNarrowGroupBack\(\{ flow: groupFlow, sheetNav: \{ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate \} \}\)/)
  const chatOpen = read('../../ui/pages/list/chat-open.mjs')
  assert.match(chatOpen, /openRoom: rid => afterSheetRecord\(narrowSheetNav, 'group', \(\) => void openChat\(`room:\$\{rid\}`\)\)/)
})
